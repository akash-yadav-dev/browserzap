const LABELS: Record<string, string> = {
  inspect: 'Read the page',
  wait_for: 'Waited for the page',
  screenshot: 'Took a screenshot',
  console: 'Read the console',
  network: 'Read the network requests',
  scroll: 'Scrolled',
  new_tab: 'Opened a helper tab',
  close_tab: 'Closed a helper tab',
  'Needs approval': 'Asked for your approval',
  'Needs the user to type it': 'Asked you to type this yourself',
  pause: 'Handed the tab to you',
};

/**
 * The log keeps the wire names (`fill`, `target=Email value=<12 chars>`); the
 * conversation says what happened in words. Display only: nothing new is read.
 */
export function describe(action: string, details = ''): string {
  if (Object.hasOwn(LABELS, action)) return LABELS[action];
  if (action === 'navigate') {
    const url = details.replace(/^https?:\/\//, '');
    return url ? `Opened ${url}` : 'Opened a page';
  }
  if (action === 'press_key') {
    return /^text=/.test(details) ? 'Typed text at the cursor'
      : `Pressed ${details.replace(/target=.*$/, '').trim() || 'a key'}`;
  }

  const target = /target=(.+?)(?= within=| value=| onto=|$)/.exec(details)?.[1];
  const what = target ? `“${target}”` : '';
  switch (action) {
    case 'click': return what ? `Clicked ${what}` : 'Clicked';
    case 'fill': return what ? `Typed into ${what}` : 'Typed into a field';
    case 'select_option': return what ? `Chose an option in ${what}` : 'Chose an option';
    case 'upload': return what ? `Attached a file to ${what}` : 'Attached a file';
    case 'drag': {
      const onto = /onto=(.+?)(?= target=| within=|$)/.exec(details)?.[1];
      return what ? `Dragged ${what}${onto ? ` onto “${onto}”` : ''}` : 'Dragged';
    }
    case 'select_text': return what ? `Selected text in ${what}` : 'Selected text';
    case 'hover': return what ? `Pointed at ${what}` : 'Pointed at an element';
    default: return action.replace(/_/g, ' ');
  }
}
