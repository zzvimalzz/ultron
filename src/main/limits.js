'use strict';
const os = require('os');
const path = require('path');
const { homeOf } = require('../hub/cli');
const { claudeAccountId } = require('./profiles');

// The accounts of one provider that sign in through the same CLI folder, in the user's order.
function sharingHome(account, accounts) {
  const home = a => path.resolve(homeOf(a)).toLowerCase();
  return accounts.filter(a => a.provider === account.provider && home(a) === home(account));
}

// One CLI folder holds one sign-in, so its limits belong to one account: the Claude account whose desktop profile
// has the same id, or else the first account using that folder.
function ownsSignIn(account, accounts) {
  if (account.provider === 'claude') {
    const desktop = claudeAccountId({ dataDir: account.dataDir });
    const cli = claudeAccountId({ cliHome: account.cliHome || os.homedir() });
    if (desktop && cli) return desktop === cli;
  }
  return sharingHome(account, accounts)[0]?.id === account.id;
}

// Signing in on a shared folder would replace the login of the account that owns it, so any other account needs its own.
const needsOwnHome = (account, accounts) => sharingHome(account, accounts).length > 1 && !ownsSignIn(account, accounts);

// The limits a check of this account's CLI folder may show on its card. A folder of its own signed in to some other
// account is worth saying; a shared one just means this account has no sign-in of its own yet.
function attributeLimits(reported, account, accounts) {
  if (ownsSignIn(account, accounts)) return reported;
  return needsOwnHome(account, accounts) ? null : { windows: [], otherLogin: true, checkedAt: reported.checkedAt };
}

// What a card shows: what the CLI last reported, overlaid with a newer limit hit from the transcripts.
// A window whose reset time has passed reads as empty until the next check.
function limitsView(reported, hit, now = Date.now()) {
  let windows = (reported?.windows || []).map(w => (w.resetsAt && w.resetsAt <= now ? { ...w, percent: 0, resetsAt: 0 } : w));
  if (hit && hit.resetsAt > now && hit.t > (reported?.checkedAt || 0)) {
    const full = { minutes: hit.minutes, percent: 100, resetsAt: hit.resetsAt };
    windows = [...windows.filter(w => w.minutes !== hit.minutes), full].sort((a, b) => a.minutes - b.minutes);
  }
  if (!windows.length) return null;
  // With several windows used up, the account is back only when the last of them resets.
  const paused = windows.filter(w => w.percent >= 100 && w.resetsAt > now).sort((a, b) => b.resetsAt - a.resetsAt)[0] || null;
  return { windows, paused, checkedAt: reported?.checkedAt || hit.t };
}

// Why there are no limits to show.
function limitsNote(detectState, reported) {
  if (!detectState) return 'checking';
  if (detectState === 'cli-missing') return 'missing';
  if (reported?.otherLogin) return 'other';
  if (reported?.unmetered) return 'unmetered';
  return detectState === 'error' || reported ? 'failed' : 'signin';
}

module.exports = { ownsSignIn, needsOwnHome, attributeLimits, limitsView, limitsNote };
