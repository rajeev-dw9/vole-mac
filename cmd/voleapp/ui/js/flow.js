// The shared flow of Clean, Optimize, Build output and Installers:
//   what will be checked -> the ledger while the engine's dry run runs ->
//   the review -> the same command, for real, in Terminal.
// The app itself never runs anything but the dry run.
import { api } from './api.js';
import { job } from './jobs.js';
import { announce, toast } from './dom.js';
import { formatAgo, sentence } from './format.js';
import { createLedger, ledgerModel, ledgerWords } from './ledger.js';
import { sizes } from './sizes.js';
import {
  pageShell, head, button, disclosure, confirmDialog, closeDialog, notice, messageView, notesList,
} from './ui.js';

// texts: { opened: [...], elsewhere: '...' } say what the engine does once
// Terminal runs the command; they differ because some engine commands ask
// before they act and some do not.
export function terminalMessage(outcome, texts) {
  if (outcome.unsure) {
    return [head({ headline: 'Vole did not get an answer', line: 'Terminal may have opened: look there before you try again.', tone: 'warn' })];
  }
  if (outcome.error) {
    return messageView('Terminal could not be opened', [
      `${sentence(outcome.error)} Nothing was changed.`,
      /\(-1743\)/.test(outcome.detail) ? 'Allow it in System Settings › Privacy & Security › Automation: turn on Terminal under Vole. Then try again.'
        : !outcome.retry ? '' : 'If macOS asked whether Vole may control Terminal and the answer was no, allow it in System Settings › Privacy & Security › Automation.',
      outcome.command ? 'Or run the same command yourself: open Terminal and paste this line.' : '',
    ], { failed: true, command: outcome.command, extra: outcome.detail ? disclosure('Show what macOS said', outcome.detail) : null });
  }
  if (!outcome.opened) {
    return messageView('On a Mac, Terminal opens here', [
      `This is not a Mac, so nothing was opened. On macOS Vole opens Terminal and runs this command. ${texts.elsewhere}`,
    ], { command: outcome.command });
  }
  return messageView('Continue in Terminal', texts.opened, { command: outcome.command });
}

// Opens one of the engine's commands in Terminal. Options are the fields of
// POST /api/terminal: path (uninstall), preview, confirmed, skip_sections.
// Resolves to {opened, command}, {error, retry, detail, command}, {stale}, or
// {unsure} when
// only the answer was lost: the command may be running, so it is no failure.
export async function openInTerminal(action, options = {}) {
  const body = { action, ...(typeof options === 'string' ? { path: options } : options) };
  try {
    const res = await api.post('/api/terminal', body);
    sizes.forget();
    return { opened: Boolean(res.opened), command: res.command || '' };
  } catch (err) {
    // 409: the preview is missing, used, or too old to confirm against.
    if (err.status === 409) return { stale: err.message };
    if (err.status === -1) {
      sizes.forget();
      return { unsure: true };
    }
    // From 500 on Terminal is what failed; below, the request or its list.
    return { error: err.message, retry: err.status >= 500, detail: err.body?.detail || '', command: err.body?.command || '' };
  }
}

// spec (every field a page can give is described in README.md):
//   { kind, title, lede,
//     start:   { headline, line, button, nodes?(), head?, status? },
//     working: { verb, unit, names?, calm?, stop?, labels?, sizes?, nodes?(), plain?(status) },
//     noun?: 'check' for a page that does not call it a scan,
//     denied?: what to do if macOS kept Vole out,
//     review(result, status) -> { nodes, empty, headline?, line?, after?, status?, actionLabel?, told?, onButton? },
//     action:  { label, texts: {opened, elsewhere}, confirm?(view), body?(view) },
//     again }
export function mountFlow(ctx, spec) {
  const shell = pageShell(ctx.main, { title: spec.title, lede: spec.lede });
  const store = job(spec.kind);
  const startHead = { headline: spec.start.headline ?? spec.title, line: spec.start.line ?? spec.lede };
  const again = (primary) => button(spec.again, { primary, refresh: true, onClick: scan });
  let mounted = true;
  let ledger = null;
  let shown = '';
  let clock = null;
  let handOff = null; // what the button of the list on screen does

  function scan() { store.start(); }

  function showStart() {
    shell.setBody(spec.start.head ?? head(startHead), spec.start.nodes?.());
    shell.setButtons(button(spec.start.button, { primary: true, refresh: true, onClick: scan }));
    shell.setStatus(spec.start.status ?? '');
  }

  function showWorking(status) {
    if (shown !== 'working') {
      // An engine command that says nothing while it works has no ledger; the
      // page shows what is being looked for instead.
      ledger = spec.working.nodes ? null : createLedger({
        names: spec.working.names, title: spec.working.title, unit: spec.working.unit, verb: spec.working.verb, labels: spec.working.labels, sizes: spec.working.sizes,
      });
      shell.setBody(ledger ? ledger.el : spec.working.nodes());
      shell.setButtons(button(spec.working.stop ?? 'Stop', { onClick: () => store.cancel() }));
      const started = new Date(Date.now() - (status.elapsed_ms || 0));
      shell.setStatus(`Started at ${started.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`);
      announce(`${spec.title}: ${spec.noun ? 'checking' : 'scanning'}.`);
    }
    if (spec.working.plain) status = spec.working.plain(status);
    shell.setHead(ledgerWords(ledger ? ledger.update(status) : ledgerModel(status), { verb: spec.working.verb, unit: spec.working.unit, calm: spec.working.calm }));
  }

  // The engine stopped early: say so above the list, and offer only a scan.
  const cutShort = (result) => result.complete === false || Boolean(result.problem);

  function showReview(status) {
    const result = status.result || {};
    const broken = cutShort(result);
    const view = spec.review(result, status);
    // Such a list can never be confirmed; only a new one can.
    const refused = store.refused && store.refused.id === status.id ? store.refused.why : '';
    const problem = result.problem || 'The scan did not finish, so this list may be incomplete.';
    shell.setBody(
      view.headline ? head({ headline: view.headline, line: view.line ?? '' }) : null,
      refused ? notice({ title: 'Terminal was not opened.', text: refused }) : null,
      broken && !view.told ? notice({ title: 'This list is incomplete.', text: spec.action.confirm ? `${problem} Scan again before you remove anything.` : problem }) : null,
      view.nodes,
      result.report ? disclosure(result.truncated ? 'Show the first part of the report' : 'Show full report', result.report) : null,
      result.truncated ? notesList(['The report is longer than this page can show.']) : null,
      view.after,
    );
    let busy = false;
    const act = async () => {
      if (busy) return;
      busy = true;
      // Clean and Optimize start the moment Terminal runs them, so the
      // confirmation happens here, on the list that was just reviewed.
      const options = { ...(spec.action.body?.(view) || {}) };
      if (spec.action.confirm) {
        if (!(await confirmDialog(spec.action.confirm(view))) || !mounted) { busy = false; return; }
        options.confirmed = true;
        options.preview = status.id;
      }
      // Not `disabled`: that would drop the keyboard's place on the page.
      go.setAttribute('aria-disabled', 'true');
      go.textContent = 'Opening Terminal…';
      const outcome = await openInTerminal(spec.kind, options);
      if (outcome.stale) {
        store.refused = { id: status.id, why: outcome.stale };
        rendered = null; // the same list, drawn without its button
        if (mounted) {
          render(store.status);
          announce(`Terminal was not opened. ${outcome.stale}`);
        }
        await store.refresh(); // another tab may hold a newer list
        // The newer scan takes the page over, and the reason with it.
        if (mounted && store.status.id !== status.id) {
          toast(`Terminal was not opened. ${{ done: 'A newer list is shown now.', running: 'A newer scan is running.' }[store.status.state] ?? 'A newer scan did not finish.'}`);
        }
        return;
      }
      store.handed = outcome;
      store.emit();
      if (mounted) render(store.status);
    };
    // Build output and Installers scan again in Terminal and ask there, so one
    // folder that could not be read must not take the button away for good.
    const go = view.empty || refused || (broken && spec.action.confirm) ? null
      : button(view.actionLabel ?? spec.action.label, { primary: true, onClick: act });
    handOff = go ? act : null;
    if (go) view.onButton?.(go); // a page with ticks turns it off when none is left
    shell.setButtons(again(!go), go);
    const since = Date.now() - (status.age_ms || 0);
    const stamp = () => shell.setStatus(view.status ?? '', `${spec.noun ? 'Checked' : 'Scanned'} ${formatAgo(Date.now() - since)}`);
    stamp();
    clearInterval(clock);
    clock = setInterval(stamp, 30000);
  }

  function showHanded(outcome) {
    shell.setBody(terminalMessage(outcome, spec.action.texts));
    // After Clean or Optimize ran, the list is out of date: only a new scan
    // makes sense. For the others, or if Terminal never opened, the list is
    // still what the engine would show.
    const failed = Boolean(outcome.error);
    const back = () => { store.handed = null; store.emit(); };
    shell.setButtons(
      failed || !spec.action.confirm ? button('Back to the list', { onClick: back }) : null,
      // From the list again, so that Clean and Optimize ask again.
      outcome.retry ? button('Try again', { primary: true, onClick: () => { back(); handOff?.(); } }) : again(true));
    shell.setStatus('');
  }

  function showProblem(status) {
    shell.setBody(
      messageView(`The ${spec.noun ?? 'scan'} did not finish`, [sentence(status.error) || 'The engine stopped unexpectedly. Nothing was changed.', spec.denied], { failed: true }),
      status.result?.report ? disclosure('Show full report', status.result.report) : null);
    shell.setButtons(again(true));
    shell.setStatus('');
  }

  function render(status) {
    const demo = ctx.params.get('demo');
    let next = status.state === 'running' ? 'working' : status.state;
    if (demo === 'working') next = 'working';
    if (demo === 'start') next = 'idle';
    if (next === 'done' && store.handed) next = 'handed';
    const before = shown;
    // A store tells its listeners about every poll; only the ledger changes
    // between polls, so anything else is drawn once.
    const same = before === next && next !== 'working' && rendered === status && handedShown === store.handed;
    if (same) return;
    rendered = status;
    handedShown = store.handed;
    if (next !== 'done') clearInterval(clock);
    switch (next) {
      case 'working':
        showWorking(status.state === 'running' ? status : { activity: spec.working.demo || '', seen: 1, ...spec.working.demoStatus });
        break;
      case 'done': showReview(status); break;
      case 'handed': showHanded(store.handed); break;
      case 'failed': showProblem(status); break;
      case 'cancelled':
        showStart();
        if (before === 'working') toast('Stopped. Nothing was changed.');
        break;
      default: showStart();
    }
    shown = next;
    // The first drawing is the page itself; later ones are news.
    if (before && next !== before && ['done', 'handed', 'failed'].includes(next)) shell.announceHead();
  }
  let rendered = null;
  let handedShown = null;

  const unsubscribe = store.subscribe(render);
  render(store.status);
  if (!store.loaded) store.refresh();
  if (ctx.params.get('auto') === '1' && store.status.state === 'idle') store.start();

  return () => {
    mounted = false;
    clearInterval(clock);
    unsubscribe();
    closeDialog();
  };
}
