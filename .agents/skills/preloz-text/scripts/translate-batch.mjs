#!/usr/bin/env node

import {
  submitBatchJob,
  checkBatchJobStatus,
  collectBatchJob,
} from './gemini-batch.mjs';

function printUsage() {
  console.log(`Použitie:
  node .agents/skills/preloz-text/scripts/translate-batch.mjs <príkaz> <cesta-k-suboru> [možnosti]

Príkazy:
  submit <input-file>     Odošle jednotlivé kapitoly do Gemini Batch API
    -o, --output <cesta>  Vlastný výstupný súbor (predvolene sk-<originál>)
    -m, --model <model>   Prepíše model z .env
    --dry-run             Pripraví požiadavky bez odoslania do API

  status <file-or-state>  Overí aktuálny stav dávky v Gemini Batch API

  collect <file-or-state> Stiahne hotový preklad a uloží ho do sk-<originál>
                          (vráti exit kód 2, ak dávka ešte stále beží)

  run <input-file>        Odošle dávku, každú minútu overuje stav a uloží výsledok
    --interval <sekundy>  Interval kontroly v sekundách (predvolene: 60)
    --max-wait <sekundy>  Maximálny čas čakania v sekundách (predvolene: 3600)
    -o, --output <cesta>  Vlastný výstupný súbor
    -m, --model <model>   Prepíše model z .env`);
}

function parseArgs(argv) {
  if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') {
    printUsage();
    process.exit(0);
  }

  const command = argv[0];
  let target = null;
  let output = null;
  let model = null;
  let dryRun = false;
  let intervalSec = 60;
  let maxWaitSec = 3600;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output' || arg === '-o') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error(`Parameter ${arg} vyžaduje cestu k súboru.`);
      }
      output = val;
      i++;
    } else if (arg === '--model' || arg === '-m') {
      const val = argv[i + 1];
      if (!val || val.startsWith('-')) {
        throw new Error(`Parameter ${arg} vyžaduje názov modelu.`);
      }
      model = val;
      i++;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--interval') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 1) {
        throw new Error('Parameter --interval musí byť kladné číslo (sekundy).');
      }
      intervalSec = val;
      i++;
    } else if (arg === '--max-wait') {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 1) {
        throw new Error('Parameter --max-wait musí byť kladné číslo (sekundy).');
      }
      maxWaitSec = val;
      i++;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith('-')) {
      throw new Error(`Neznámy parameter: ${arg}`);
    } else if (!target) {
      target = arg;
    } else {
      throw new Error(`Neočakávaný argument: ${arg}`);
    }
  }

  if (!target) {
    throw new Error(`Chýba cesta k súboru pre príkaz "${command}".`);
  }

  return { command, target, output, model, dryRun, intervalSec, maxWaitSec };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.command === 'submit') {
    const result = await submitBatchJob({
      inputPath: args.target,
      outputPath: args.output,
      model: args.model,
      dryRun: args.dryRun,
    });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  if (args.command === 'status') {
    const result = await checkBatchJobStatus(args.target);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return;
  }

  if (args.command === 'collect') {
    const result = await collectBatchJob(args.target);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (!result.success) {
      process.exit(result.code === 'RUNNING' ? 2 : 1);
    }
    return;
  }

  if (args.command === 'run') {
    const submitRes = await submitBatchJob({
      inputPath: args.target,
      outputPath: args.output,
      model: args.model,
      dryRun: false,
    });
    console.error(
      `[Batch] Odoslané: ${submitRes.batchId} (${submitRes.requestCount} požiadaviek, model: ${submitRes.model})`
    );

    const startedAt = Date.now();
    const maxWaitMs = args.maxWaitSec * 1000;
    const intervalMs = args.intervalSec * 1000;

    while (true) {
      if (Date.now() - startedAt > maxWaitMs) {
        throw new Error(
          `Vypršal limit čakania (${args.maxWaitSec} s). Stav môžeš neskôr overiť cez: status "${submitRes.stateFile}"`
        );
      }

      await sleep(intervalMs);
      const status = await checkBatchJobStatus(submitRes.stateFile);
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      console.error(`[Batch +${elapsedSec}s] Stav: ${status.state}`);

      if (status.isSuccess) {
        const collected = await collectBatchJob(submitRes.stateFile);
        process.stdout.write(JSON.stringify(collected, null, 2) + '\n');
        if (!collected.success) {
          process.exit(1);
        }
        return;
      }

      if (status.isFailed) {
        process.stdout.write(JSON.stringify(status, null, 2) + '\n');
        process.exit(1);
      }
    }
  }

  throw new Error(`Neznámy príkaz "${args.command}". Povolené sú: submit, status, collect, run.`);
}

main().catch((err) => {
  console.error(`Chyba: ${err.message}`);
  process.exit(1);
});
