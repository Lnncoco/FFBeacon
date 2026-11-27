// Runs the API and the Vite UI together; whichever stops first takes the whole dev session down.
const procs = [
  Bun.spawn(['bun', 'run', '--no-orphans', '--cwd', 'apps/ffbeacon', 'dev'], {
    stdio: ['inherit', 'inherit', 'inherit'],
  }),
  Bun.spawn(['bun', 'run', '--no-orphans', '--cwd', 'apps/web', 'dev'], {
    stdio: ['inherit', 'inherit', 'inherit'],
  }),
];

let stopping = false;

function shutdown(code: number): never {
  if (!stopping) {
    stopping = true;
    for (const proc of procs) {
      proc.kill();
    }
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));

const first = await Promise.race(procs.map(async (proc) => ({ proc, code: await proc.exited })));
shutdown(first.code);
