import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Set `NETLIFY_CLI_TEST_BIN` to run the tests against another build of the CLI,
// such as an install of the modular packages.
export const cliPath = process.env.NETLIFY_CLI_TEST_BIN ?? path.resolve(__dirname, '../../../bin/run.js')
