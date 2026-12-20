import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/lib/supabase';

export interface ApplianceSchedule {
  id: string;
  applianceId: string;
  applianceName: string;
  homeId: string;
  startAt: string; // ISO
  endAt: string; // ISO
  label: string;
  started: boolean;
}

const STORAGE_KEY = 'homeview_appliance_schedules';

export function listApplianceSchedules(): ApplianceSchedule[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ApplianceSchedule[]) : [];
  } catch {
    return [];
  }
}

function writeSchedules(items: ApplianceSchedule[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

export function saveApplianceSchedule(schedule: ApplianceSchedule): void {
  const existing = listApplianceSchedules().filter(
    (s) => s.applianceId !== schedule.applianceId
  );
  existing.push(schedule);
  writeSchedules(existing);
}

/**
 * Background hook mounted in AppShell that watches AI-scheduled appliances
 * and automatically turns them ON at startAt and OFF at endAt in Supabase.
 */
export function useApplianceAutoScheduler(homeId: string | undefined) {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!homeId || !supabase) return;

    const tick = async () => {
      const client = supabase;
      if (!client) return;
      const schedules = listApplianceSchedules();
      if (schedules.length === 0) return;

      const now = Date.now();
      let changed = false;
      const remaining: ApplianceSchedule[] = [];

      for (const item of schedules) {
        if (item.homeId !== homeId) {
          remaining.push(item);
          continue;
        }

        const startMs = Date.parse(item.startAt);
        const endMs = Date.parse(item.endAt);

        if (now >= endMs) {
          // Schedule finished: turn appliance OFF automatically
          await client
            .from('appliances')
            .update({ power_on: false, updated_at: new Date().toISOString() })
            .eq('id', item.applianceId);
          await client.from('activity_log').insert({
            home_id: homeId,
            appliance_id: item.applianceId,
            action: `${item.applianceName} auto-switched Off (schedule ${item.label} completed)`,
            actor: 'auto',
            carbon_intensity: null,
          });
          changed = true;
          continue; // remove completed schedule
        }

        if (now >= startMs && !item.started) {
          // Schedule started: turn appliance ON with Auto mode enabled
          await client
            .from('appliances')
            .update({
              power_on: true,
              auto_mode: true,
              updated_at: new Date().toISOString(),
            })
            .eq('id', item.applianceId);
          await client.from('activity_log').insert({
            home_id: homeId,
            appliance_id: item.applianceId,
            action: `${item.applianceName} auto-switched On (${item.label})`,
            actor: 'auto',
            carbon_intensity: null,
          });
          remaining.push({ ...item, started: true });
          changed = true;
          continue;
        }

        remaining.push(item);
      }

      if (changed) {
        writeSchedules(remaining);
        void queryClient.invalidateQueries({ queryKey: ['appliances', homeId] });
        void queryClient.invalidateQueries({ queryKey: ['activity-log', homeId] });
      }
    };

    void tick();
    const timer = setInterval(() => void tick(), 10_000);
    return () => clearInterval(timer);
  }, [homeId, queryClient]);
}
