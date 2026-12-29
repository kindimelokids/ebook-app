import { startApp } from './server.ts';

/** Starts the app, prints its process group, and returns without stopping it: what a test that forgot to stop it does. */
const app = await startApp();
console.log(`group ${app.group}`);
console.log(`pgdir ${app.pgDir}`);
console.log(`pgport ${app.pgPort}`);
