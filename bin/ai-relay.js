#!/usr/bin/env node
'use strict';

const argv = process.argv.slice(2);
const cmd = argv[0];

if (cmd === 'serve') {
  require('../src/server').serve();
} else if (cmd === 'status') {
  require('../src/setup').status();
} else if (cmd === 'uninstall') {
  require('../src/setup').uninstall();
} else if (cmd === '--version' || cmd === '-v') {
  console.log(require('../package.json').version);
} else if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log(`AI Relay ${require('../package.json').version}

  ai-relay setup        Find your AI programs, plug the relay in, create the shared folder
  ai-relay status       Show which AIs are plugged in, limits and recent hand-offs
  ai-relay uninstall    Unplug the relay from every AI program
  ai-relay serve        (used by the AI programs) run the relay server

Running it with no command (or double-clicking it) starts setup.`);
} else {
  // No command (double-click) or "setup".
  require('../src/setup').setup(argv.slice(cmd === 'setup' ? 1 : 0)).catch(e => { console.error(e); process.exitCode = 1; });
}
