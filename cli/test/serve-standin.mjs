// Run the stand-in on its own, for trying KanMan by hand: prints its origin and stays up.
//   node test/serve-standin.mjs
//   KANOOGI_API=<origin> KANOOGI_CREDENTIAL_STORE=file KANOOGI_STATE_DIR=/tmp/k node dist/kanoogi.mjs login
import { startStandin } from './standin.mjs';

const s = await startStandin();
console.log(s.origin);
