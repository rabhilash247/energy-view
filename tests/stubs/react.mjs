// Just enough of React to run a data hook outside a browser.
let current = null;

export function renderHook(hook) {
  const instance = { slots: [], index: 0, effects: [], cleanups: [] };
  const render = () => {
    instance.index = 0;
    instance.effects = [];
    current = instance;
    try {
      return hook();
    } finally {
      current = null;
    }
  };
  let result = render();
  for (const effect of instance.effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') instance.cleanups.push(cleanup);
  }
  return {
    get result() {
      return result;
    },
    rerender() {
      result = render();
      return result;
    },
    unmount() {
      for (const cleanup of instance.cleanups.splice(0)) cleanup();
    },
  };
}

function slot(initial) {
  const instance = current;
  const index = instance.index++;
  if (!(index in instance.slots)) instance.slots[index] = initial();
  return [instance, index];
}

export function useState(initial) {
  const [instance, index] = slot(() => (typeof initial === 'function' ? initial() : initial));
  const set = (next) => {
    instance.slots[index] = typeof next === 'function' ? next(instance.slots[index]) : next;
  };
  return [instance.slots[index], set];
}

export function useRef(initial) {
  const [instance, index] = slot(() => ({ current: initial }));
  return instance.slots[index];
}

export function useEffect(effect) {
  current.effects.push(effect);
}

export const useCallback = (fn) => fn;
export const useMemo = (fn) => fn();
