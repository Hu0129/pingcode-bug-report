#!/usr/bin/env node
'use strict';

const commands = {
  create: require('../scripts/submit.js').main,
  update: require('../scripts/update_existing.js').main,
};

const [command, ...args] = process.argv.slice(2);
if (!Object.hasOwn(commands, command)) {
  console.error('Usage: pingcode-bug-report <create|update> --input FILE (--dry-run | --submit)');
  process.exitCode = 1;
} else {
  commands[command](args).catch((error) => {
    console.error(`PingCode bug ${command}: ${error.message}`);
    process.exitCode = 1;
  });
}
