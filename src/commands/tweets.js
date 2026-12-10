import { execute } from '../lib/execute.js';
import { buildTweetsQuery } from '../lib/query-builder.js';
import { typedAction, addUniversalFlags } from '../lib/typedCmd.js';
import { withSchema } from '../lib/schema.js';

// --raw reads the typed route tweets/:handle (the tweets themselves, no NLP summary).
const rawTweets = typedAction({
  route: (ctx) => `tweets/${encodeURIComponent(String(ctx.args[0]).replace(/^@/, ''))}`,
  spinner: (ctx) => `tweets from ${ctx.args[0]}…`,
});

export function registerTweetsCommand(program) {
  const tweets = program
    .command('tweets <handle>')
    .description('recent tweets from a Twitter account (--raw: the tweets as typed data, no summary)')
    .option('--raw', 'typed route: the raw recent tweets as data instead of the NLP summary')
    .action(async function (handle, options, cmd) {
      if (options.raw) return rawTweets.call(this, handle, options, cmd);
      const cleanHandle = handle.replace(/^@/, '');
      const queryText = buildTweetsQuery(cleanHandle);
      await execute({
        queryText,
        raw: false,
        commandContext: 'tweets',
        opts: cmd.optsWithGlobals(),
      });
    });
  addUniversalFlags(tweets);
  withSchema(tweets, {
    kind: 'object with array',
    fields: { tweets: 'array<{ text, createdAt, ... }> — only with --raw; without it the answer is a text summary' },
    note: '--raw costs more per call (paid Twitter data).',
  });
}
