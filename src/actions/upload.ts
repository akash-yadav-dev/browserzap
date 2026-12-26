/**
 * `file_upload`: attach one local file the person approved to the page's file input.
 */

import type { ActionResult } from '../types/protocol';
import { CONFIRMATION_RISKS, type EngineFailure, type ResolvedTarget, type Target } from '../types/engine';
import { type ActionContext, normName, pageState, type Params } from './context';
import { ActionFailure, completed, fromEngine } from './results';
import { engine } from './engine-client';
import { cursorLabel, drawCursor } from './input';
import { cdp, ensureDebuggerAttached } from './debugger';
import { settleBeforeAction } from './settle';
import { attachThroughChooser } from './dialogs';
import { checkPage, gateChallenge, requireApproval } from './policy';
import { describeResolved, resolveTarget, targetWait } from './targeting';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Opening a file chooser means pressing the button, and the approval above is only for the file. A button that submits,
 * sends, deletes or pays is never pressed for that: it is not a file button, whatever the agent takes it for.
 */
async function refuseCommitButton(ctx: ActionContext, target: ResolvedTarget): Promise<ResolvedTarget> {
  const now = await engine<ResolvedTarget | EngineFailure>(ctx.tabId, 'resolve', { target: { ref: target.ref }, purpose: 'click', scroll: true });
  if (!now.ok) throw fromEngine(now);
  const pressed = now.presses ?? now;
  if (CONFIRMATION_RISKS.has(pressed.risk)) {
    throw new ActionFailure('TARGET_NOT_INTERACTABLE',
      `${describeResolved(now)} is not a file input, and pressing it could do more than open a file chooser (it reads as an action that needs approval), so nothing was pressed.`, {
        evidence: { risk: pressed.risk },
        nextAction: 'Target the page\'s own "Choose file" input (page_inspect lists it), or ask the user to attach the file.',
      });
  }
  return now;
}

/**
 * file_upload (ROADMAP 0.5.4): attach one local file to the page's file input.
 * The MCP server has checked the path exists and fits the limits; here the
 * target must resolve to an <input type="file">, and the person approves this
 * exact file for this exact input every time. The debugger attaches it
 * (DOM.setFileInputFiles), which fires the page's own input/change events.
 */
export async function doUpload(id: string, ctx: ActionContext, params: Params): Promise<ActionResult> {
  const page = await checkPage(ctx);
  const filePath = String(params.path ?? '');
  const fileName = String(params.fileName ?? '');
  const sizeBytes = Number(params.sizeBytes ?? 0);
  if (!filePath || !fileName) throw new ActionFailure('INVALID_ARGUMENT', 'file_upload needs a checked file path.');
  const settledMs = await settleBeforeAction(ctx);
  const { resolved } = await resolveTarget(ctx, params.target as Target, 'probe', Math.max(0, targetWait(params) - settledMs));
  gateChallenge(ctx, resolved);
  const probe = await engine<{ ok: boolean; code?: string; message?: string; files?: number; names?: string[]; canOpenChooser?: boolean }>(ctx.tabId, 'fileInput', { ref: resolved.ref, phase: 'check' });
  // A button that opens a file chooser the page creates on click (Medium's
  // "Add an image"): attach through the intercepted chooser instead.
  const viaChooser = !probe.ok && probe.canOpenChooser === true && Boolean(resolved.point);
  if (!probe.ok && !viaChooser) throw fromEngine(probe as never);

  // The person may have chosen a file from the page's own picker before the
  // agent called file_upload. Report the existing input state and leave it as
  // is; asking to upload another file would be redundant and could replace it.
  if ((probe.files ?? 0) > 0) {
    const names = probe.names ?? [];
    // We can compare names without reading file contents. Require exactly one
    // selected file before calling it a name match; filenames do not prove the
    // selected bytes are the same as the requested path.
    const selectionNameMatchesRequest = probe.files === 1 && names.length === 1 && names[0] === fileName;
    const selected = names.length ? names.map((name) => `"${name}"`).join(', ') : `${probe.files} file(s)`;
    return completed(id, `A file is already selected for ${describeResolved(resolved)}: ${selected}. BrowserZap left it unchanged and did not request upload approval.`, {
      evidence: {
        verified: true,
        alreadySelected: true,
        requestedFileName: fileName,
        selectionNameMatchesRequestedFile: selectionNameMatchesRequest,
        selectedFileNames: names,
        filesOnInput: probe.files,
      },
      nextAction: selectionNameMatchesRequest
        ? 'The single selected filename matches the requested filename. Continue with the file already selected; no additional upload approval is needed.'
        : 'The existing selection differs from the requested file. Ask the person whether to continue with the selected file or change the page selection; do not replace it automatically.',
      payload: { ref: resolved.ref, element: { role: resolved.role, name: resolved.name } },
    }, await pageState(ctx.tabId));
  }

  if (viaChooser) await refuseCommitButton(ctx, resolved);

  await requireApproval(ctx, {
    fingerprint: `upload|${fileName}|${sizeBytes}|${resolved.role}|${normName(resolved.name)}`,
    origin: page.origin,
    summary: `Attach file "${fileName}" (${formatBytes(sizeBytes)}) to ${describeResolved(resolved)}`,
    risk: 'external_side_effect',
    category: 'upload',
    docId: resolved.docId,
    url: resolved.url,
  }, typeof params.approvalId === 'string' ? params.approvalId : undefined, resolved.ref);

  // Re-check origin and target after approval (SEC H-3): approval may have waited while the page shifted or navigated.
  const pageAfter = await checkPage(ctx);
  if (pageAfter.origin !== page.origin) {
    throw new ActionFailure('STALE_SNAPSHOT', `The page moved to ${pageAfter.origin} while waiting for upload approval; nothing was attached.`, {
      nextAction: 'Run page_inspect on the current page before uploading.',
    });
  }
  const clickPoint = viaChooser ? (await refuseCommitButton(ctx, resolved)).point ?? resolved.point : undefined;
  if (!viaChooser) {
    const rechecked = await engine<{ ok: boolean }>(ctx.tabId, 'resolve', { target: { ref: resolved.ref }, purpose: 'probe', scroll: false });
    if (!rechecked.ok) throw fromEngine(rechecked as never);
  }

  if (viaChooser && clickPoint) {
    drawCursor(ctx, { phase: 'click', point: clickPoint, label: cursorLabel('click', resolved.name, resolved.sensitive) });
    const attachedByChooser = await attachThroughChooser(ctx.tabId, clickPoint, [filePath]);
    if (!attachedByChooser) {
      throw new ActionFailure('TARGET_NOT_INTERACTABLE',
        `${describeResolved(resolved)} is not a file input, and clicking it did not ask for a file.`,
        { nextAction: 'Run page_inspect and target the control that opens the file picker, or the "Choose file" input itself.' });
    }
    return completed(id, `Attached "${fileName}" (${formatBytes(sizeBytes)}) through the file chooser ${describeResolved(resolved)} opens; no dialog was shown.`, {
      evidence: { verified: true, fileName, sizeBytes, via: 'fileChooser' },
      payload: { ref: resolved.ref, element: { role: resolved.role, name: resolved.name } },
    }, await pageState(ctx.tabId));
  }

  await ensureDebuggerAttached(ctx.tabId);
  const mark = `u${Date.now().toString(36)}`;
  const marked = await engine<{ ok: boolean; code?: string; message?: string }>(ctx.tabId, 'fileInput', { ref: resolved.ref, phase: 'mark', mark });
  if (!marked.ok) throw fromEngine(marked as never);
  try {
    const { root } = await cdp<{ root: { nodeId: number } }>(ctx.tabId, 'DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp<{ nodeId: number }>(ctx.tabId, 'DOM.querySelector', { nodeId: root.nodeId, selector: `[data-browserzap-upload="${mark}"]` });
    if (!nodeId) throw new ActionFailure('STALE_SNAPSHOT', 'The file input changed before the file could be attached. Run page_inspect again.');
    await cdp(ctx.tabId, 'DOM.setFileInputFiles', { files: [filePath], nodeId });
  } finally {
    await engine(ctx.tabId, 'fileInput', { phase: 'unmark' }).catch(() => {});
  }
  const after = await engine<{ ok: boolean; files?: number; names?: string[] }>(ctx.tabId, 'fileInput', { ref: resolved.ref, phase: 'check' });
  const attached = Boolean(after.ok && after.names?.includes(fileName));
  const handedOver = attached ? null
    : await engine<{ ok: boolean; names?: string[] }>(ctx.tabId, 'fileInput', { phase: 'received', mark }).catch(() => null);
  if (handedOver?.names?.includes(fileName)) {
    return completed(id, `Gave "${fileName}" (${formatBytes(sizeBytes)}) to the page through ${describeResolved(resolved)}. The page took it and emptied its file input, as many upload widgets do.`, {
      evidence: { verified: true, fileName, sizeBytes, takenByPage: true, filesOnInput: after.ok ? after.files ?? 0 : 0 },
      nextAction: 'Check with page_inspect that the page shows the file (or an error about it). Do not attach it again before that.',
      payload: { ref: resolved.ref, element: { role: resolved.role, name: resolved.name } },
    }, await pageState(ctx.tabId));
  }
  if (!attached) {
    throw new ActionFailure('POSTCONDITION_NOT_MET', `Chrome did not report "${fileName}" on ${describeResolved(resolved)} after attaching it.`, {
      nextAction: 'Check the page with page_inspect; the site may have replaced its file input.',
    });
  }
  return completed(id, `Attached "${fileName}" (${formatBytes(sizeBytes)}) to ${describeResolved(resolved)}.`, {
    evidence: { verified: true, fileName, sizeBytes, filesOnInput: after.files ?? 1 },
    payload: { ref: resolved.ref, element: { role: resolved.role, name: resolved.name } },
  }, await pageState(ctx.tabId));
}
