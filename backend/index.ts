// Vercel entrypoint: Vercel runs the exported Express app as a function.
// Local development and Docker start from src/server.ts instead.
import type { Express } from 'express';
import { createApp } from './src/app.js';

const app: Express = createApp();

export default app;
