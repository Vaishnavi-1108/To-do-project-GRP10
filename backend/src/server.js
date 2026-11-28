import { createApp } from './app.js';

const production = process.env.NODE_ENV === 'production';
const app = await createApp();

await app.listen({
  port: Number(process.env.PORT) || 5000,
  host: production ? '0.0.0.0' : 'localhost'
});
