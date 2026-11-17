import { stack } from './stack.mjs';
try { await stack('production', process.argv[2]); }
catch (error) { console.error(error.message); process.exitCode = 1; }
