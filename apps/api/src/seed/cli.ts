import { clock } from '../clock';
import { config } from '../config';
import { connect, disconnect } from '../db';
import { runSeed } from './run';

connect(config.mongoUrl)
  .then(async () => {
    await runSeed();
    await clock.load();
  })
  .then(disconnect)
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
