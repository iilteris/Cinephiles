// Only the development Compose database and the isolated CI scan use seed data.
export function checkSeedTarget(env: NodeJS.ProcessEnv) {
  const reject = () => new Error('Seeding requires a local development or CI scan database');
  if (env.NODE_ENV === 'production' || !env.DATABASE_URL) throw reject();
  let url: URL;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    throw reject();
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const development = url.port === '5433' && url.pathname === '/movie_tv_review';
  const scan = env.GITHUB_ACTIONS === 'true' && url.port === '5432' && url.pathname === '/zap';
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !local || !(development || scan) ||
      (url.search && url.search !== '?schema=public')) throw reject();
}
