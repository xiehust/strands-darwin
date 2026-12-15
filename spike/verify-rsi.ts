/** Offline controller, real Darwin interventions and Harbor-format files. No Harbor install needed. */
import { execFileSync } from 'node:child_process';

execFileSync('python3', ['-B', 'spike/verify-rsi.py'], { stdio: 'inherit', timeout: 120_000 });
