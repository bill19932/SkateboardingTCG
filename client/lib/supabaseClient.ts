function makeStub() {
  return {
    channel: (name: string) => ({
      name,
      subscribe: async () => ({ error: null }),
      on: (_type: string, _opts: any, _cb?: any) => {},
      send: async (_payload: any) => {},
      unsubscribe: () => {},
    }),
    from: (_table: string) => ({
      on: () => ({ subscribe: async () => ({ data: null }) })
    })
  } as any;
}

const _windowAny = typeof window !== 'undefined' ? (window as any) : undefined;
let supabase: any = makeStub();

// If a supabase client was injected onto window by other code, prefer that.
if (_windowAny && _windowAny.__supabase_client) {
  supabase = _windowAny.__supabase_client;
}

export { supabase };
