// Prints the names of all adapters as JSON, used by CI to create one job per adapter.
import { getAdapters } from './adapters.ts';

console.log(JSON.stringify(getAdapters().map(({ name }) => name)));
