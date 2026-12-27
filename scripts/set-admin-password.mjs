#!/usr/bin/env node
import './load-env.mjs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { promptPassword } from './create-admin.mjs';

const USAGE =
  'Usage: npm run admin:set-password -- --email <email>\n' +
  'The new password is requested interactively and is never echoed or accepted as an argument.';

async function main() {
  const argv = process.argv.slice(2);
  if (argv.some(arg => arg === '--password' || arg.startsWith('--password='))) {
    console.error('Plaintext --password is not supported. Enter the password interactively.');
    console.error(USAGE);
    process.exit(64);
  }

  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { email: { type: 'string' } },
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    process.exit(64);
  }

  const email = values.email?.trim().toLowerCase();
  if (!email) {
    console.error(USAGE);
    process.exit(64);
  }

  if (!process.stdin.isTTY) {
    console.error('This command requires an interactive terminal to read the password securely.');
    console.error(USAGE);
    process.exit(64);
  }

  for (const variable of ['DATABASE_URL', 'BETTER_AUTH_URL', 'BETTER_AUTH_SECRET']) {
    if (!process.env[variable]) {
      console.error(`${variable} is required to reset a user password.`);
      process.exit(69);
    }
  }

  let password;
  try {
    password = await promptPassword('New password: ');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Password entry aborted.');
    process.exit(1);
  }
  if (!password) {
    console.error('A non-empty password is required.');
    process.exit(64);
  }

  try {
    const { auth, authPool } = await import('../lib/auth.ts');
    const ctx = await auth.$context;
    const found = await ctx.internalAdapter.findUserByEmail(email);
    const user = found?.user ?? found;
    if (!user?.id) {
      console.error(`No user found for ${email}.`);
      await authPool.end();
      process.exit(1);
    }
    const hashedPassword = await ctx.password.hash(password);
    if (await ctx.internalAdapter.findCredentialAccount(user.id)) {
      await ctx.internalAdapter.updatePassword(user.id, hashedPassword);
    } else {
      await ctx.internalAdapter.linkAccount({
        userId: user.id,
        providerId: 'credential',
        accountId: user.id,
        password: hashedPassword,
      });
    }
    await ctx.internalAdapter.deleteUserSessions(user.id);
    console.log(`Password updated for ${user.email} (${user.id}). Active sessions were revoked.`);
    await authPool.end();
    process.exit(0);
  } catch (error) {
    console.error(error?.body?.message || error?.message || 'Could not reset the password.');
    process.exit(1);
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  await main();
}
