import { stack } from './stack.mjs';
try { await stack('development', process.argv[2]); }
catch (error) { console.error(error.message); process.exitCode = 1; }
