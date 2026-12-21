import path from 'node:path';

const env = process.env;
const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d);
const root = path.resolve(process.cwd(), '../..');
const prod = env.NODE_ENV === 'production';
const DEFAULT_SECRET = 'dev-only-change-me';
/** TRUST_PROXY: unset/false = off (native dev), a number = hops (compose: 1, nginx fronts the api), anything else is passed to express. */
const proxy = (v: string | undefined): boolean | number | string => (!v || v === 'false' || v === '0' ? false : v === 'true' ? 1 : Number.isNaN(Number(v)) ? v : Number(v));

// Mutable on purpose: tests point docsUrl/filesDir at their own fixtures.
export const config = {
  port: num(env.PORT, 4000),
  mongoUrl: env.MONGO_URL ?? 'mongodb://localhost:27017/supplier_portal?replicaSet=rs0',
  jwtSecret: env.JWT_SECRET ?? DEFAULT_SECRET,
  jwtTtl: env.JWT_TTL ?? '8h',
  filesDir: path.resolve(env.FILES_DIR ?? './.data/files'),
  modelsDir: path.resolve(env.MODELS_DIR ?? path.join(root, 'seed/models')),
  samplesDir: path.resolve(env.SAMPLES_DIR ?? path.join(root, 'seed/samples')),
  seedFile: path.resolve(env.SEED_FILE ?? path.join(root, 'seed/seed-data.json')),
  docsUrl: env.DOCS_URL ?? 'http://localhost:8000',
  corsOrigin: env.CORS_ORIGIN ?? 'http://localhost:5173',
  enableDevClock: (env.ENABLE_DEV_CLOCK ?? String(!prod)) === 'true',
  seedOnStart: (env.SEED_ON_START ?? String(!prod)) === 'true',
  seedDemo: (env.SEED_DEMO ?? 'false') === 'true',
  seedBench: (env.BENCH_SEED ?? 'false') === 'true', // volume data for scripts/bench
  workerPollMs: num(env.WORKER_POLL_MS, 1000),
  approvalSlaWorkingDays: num(env.APPROVAL_SLA_WORKING_DAYS, 2),
  reminderHoursBefore: num(env.REMINDER_HOURS_BEFORE, 24),
  defaultRfqDays: num(env.DEFAULT_RFQ_DAYS, 21),
  maxUploadMb: num(env.MAX_UPLOAD_MB, 30),
  reviewThreshold: num(env.REVIEW_THRESHOLD, 0.8),
  holidays: (env.HOLIDAYS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  logLevel: env.LOG_LEVEL ?? 'info',
  loginRateMax: num(env.LOGIN_RATE_MAX, 30),
  uploadRatePerMin: num(env.UPLOAD_RATE_PER_MIN, 30),
  uploadRatePerRfqHour: num(env.UPLOAD_RATE_PER_RFQ_HOUR, 100),
  trustProxy: proxy(env.TRUST_PROXY),
};

/** Refuses to boot in production with development defaults. Throws; call before connecting anything. */
export function assertSafeConfig(c: Pick<typeof config, 'jwtSecret' | 'enableDevClock' | 'seedOnStart'>, nodeEnv = env.NODE_ENV): void {
  if (nodeEnv !== 'production') return;
  const problems: string[] = [];
  if (c.jwtSecret === DEFAULT_SECRET || Buffer.byteLength(c.jwtSecret) < 32) problems.push('JWT_SECRET must be set to a random value of at least 32 bytes');
  if (c.enableDevClock) problems.push('ENABLE_DEV_CLOCK must be false');
  if (c.seedOnStart) problems.push('SEED_ON_START must be false (demo users have known passwords)');
  if (problems.length) throw new Error(`Unsafe production configuration: ${problems.join('; ')}`);
}
