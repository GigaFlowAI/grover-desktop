import { startDesktop } from './shell/boot'
import { MODULES } from './compose'

// the main process entry (`pnpm bundle` makes dist/main.js).
void startDesktop(MODULES)
