const SERVICES = [
  { name: 'App', port: 3000 },
  { name: 'Admin', port: 3100 },
  { name: 'Spellbook', port: 6006 },
  { name: 'Spellbook MCP', port: 6070 },
  { name: 'Supabase', port: 54321 },
];

function probe({ port }: { port: number }) {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 300);
    Bun.connect({
      hostname: '127.0.0.1',
      port,
      socket: {
        open(socket) {
          clearTimeout(timer);
          socket.end();
          resolve(true);
        },
        data() {},
      },
    }).catch(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

export function getServices() {
  return Promise.all(SERVICES.map(async (s) => ({ ...s, up: await probe(s) })));
}
