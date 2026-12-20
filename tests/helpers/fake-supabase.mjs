// A small in-memory Supabase: tables, sign-in, rpc, realtime channels and function calls.
// It does not model row level security, so these tests cannot prove the database rules.

function project(row, columns) {
  if (!columns || columns.includes('*') || columns.includes('(')) return { ...row };
  return Object.fromEntries(columns.split(',').map((c) => c.trim()).map((c) => [c, row[c]]));
}

export function createFakeDb(seed = {}) {
  const tables = new Map(Object.entries(seed).map(([name, rows]) => [name, rows.map((r) => ({ ...r }))]));
  const users = new Map();
  const failures = new Map();
  const functions = new Map();
  const channels = new Set();
  let sequence = 0;

  const rows = (name) => {
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name);
  };
  const newRow = (value) => ({
    id: `row-${++sequence}`,
    created_at: new Date().toISOString(),
    ...value,
  });

  class Query {
    constructor(table) {
      this.table = table;
      this.operation = 'select';
      this.filters = [];
      this.sorting = [];
    }
    select(columns) {
      this.columns = columns;
      return this;
    }
    insert(values) {
      this.operation = 'insert';
      this.values = [values].flat();
      return this;
    }
    upsert(values, options) {
      this.operation = 'upsert';
      this.values = [values].flat();
      this.conflict = (options?.onConflict ?? 'id,home_id').split(',');
      return this;
    }
    update(patch) {
      this.operation = 'update';
      this.patch = patch;
      return this;
    }
    eq(column, value) {
      this.filters.push((r) => r[column] === value);
      return this;
    }
    is(column, value) {
      this.filters.push((r) => (r[column] ?? null) === value);
      return this;
    }
    in(column, list) {
      this.filters.push((r) => list.includes(r[column]));
      return this;
    }
    gte(column, value) {
      this.filters.push((r) => r[column] >= value);
      return this;
    }
    order(column, options) {
      this.sorting.push([column, options?.ascending === false ? -1 : 1]);
      return this;
    }
    limit(count) {
      this.max = count;
      return this;
    }
    single() {
      this.expect = 'one';
      return this;
    }
    maybeSingle() {
      this.expect = 'zero-or-one';
      return this;
    }
    then(resolve, reject) {
      return Promise.resolve().then(() => this.run()).then(resolve, reject);
    }

    run() {
      const failure = failures.get(`${this.table}.${this.operation}`);
      if (failure) return { data: null, error: new Error(failure) };

      const all = rows(this.table);
      const matches = () => all.filter((r) => this.filters.every((f) => f(r)));
      let result;

      if (this.operation === 'insert') {
        result = this.values.map(newRow);
        all.push(...result);
      } else if (this.operation === 'upsert') {
        result = this.values.map((value) => {
          const keys = this.conflict.filter((k) => value[k] !== undefined);
          const found = all.find((r) => keys.length && keys.every((k) => r[k] === value[k]));
          if (found) return Object.assign(found, value);
          const row = newRow(value);
          all.push(row);
          return row;
        });
      } else if (this.operation === 'update') {
        result = matches().map((r) => Object.assign(r, this.patch));
      } else {
        result = matches();
        for (const [column, direction] of [...this.sorting].reverse()) {
          result = [...result].sort((a, b) => (a[column] > b[column] ? direction : a[column] < b[column] ? -direction : 0));
        }
        if (this.max !== undefined) result = result.slice(0, this.max);
      }

      const data = result.map((r) => project(r, this.columns));
      if (this.expect === 'one') {
        return data.length === 1 ? { data: data[0], error: null } : { data: null, error: new Error('Row not found') };
      }
      if (this.expect === 'zero-or-one') return { data: data[0] ?? null, error: null };
      return { data, error: null };
    }
  }

  const rpcs = {
    store_device_secret: ({ p_name, p_secret }) => {
      const row = newRow({ name: p_name, secret: p_secret });
      rows('vault').push(row);
      return row.id;
    },
    rename_neighbour_atomic: ({ p_neighbour_id, p_new_name }) => {
      for (const n of rows('neighbours')) if (n.id === p_neighbour_id) n.display_name = p_new_name;
      return null;
    },
  };

  function client(authorization) {
    const token = authorization?.replace(/^Bearer /, '');
    return {
      auth: {
        getUser: async () => {
          const user = users.get(token) ?? null;
          return { data: { user }, error: user ? null : new Error('invalid token') };
        },
      },
      from: (table) => new Query(table),
      rpc: async (name, args) => {
        const failure = failures.get(`rpc.${name}`);
        if (failure) return { data: null, error: new Error(failure) };
        return { data: rpcs[name](args), error: null };
      },
      channel(name) {
        const channel = {
          name,
          listeners: [],
          on(event, filter, callback) {
            this.listeners.push({ table: filter.table, callback });
            return this;
          },
          subscribe() {
            channels.add(this);
            return this;
          },
        };
        return channel;
      },
      removeChannel: (channel) => channels.delete(channel),
      // Runs the real edge function, the way supabase-js reports its result.
      functions: {
        invoke: async (name, { body } = {}) => {
          const handler = functions.get(name);
          if (!handler) return { data: null, error: new Error(`No function ${name}`) };
          const response = await handler(
            new Request(`https://fake.supabase.test/functions/v1/${name}`, {
              method: 'POST',
              headers: authorization ? { Authorization: authorization } : {},
              body: JSON.stringify(body ?? {}),
            }),
          );
          if (!response.ok) {
            return { data: null, error: { message: `HTTP ${response.status}`, context: response } };
          }
          return { data: await response.json(), error: null };
        },
      },
    };
  }

  return {
    rows,
    client,
    functions,
    channels,
    addUser(token, user) {
      users.set(token, user);
      return user;
    },
    fail(key, message = 'forced failure') {
      failures.set(key, message);
    },
    heal() {
      failures.clear();
    },
    emit(table) {
      for (const channel of channels) for (const l of channel.listeners) if (l.table === table) l.callback();
    },
  };
}
