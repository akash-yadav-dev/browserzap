import { render } from 'preact';
import { App } from './App';
import { holdPanelPorts } from './api';
import { startTheme } from '../theme/page';

// Held from page load, not from a Preact effect: effects wait for a paint, and a panel that is not painted yet must
// still hold its tab port.
holdPanelPorts();

startTheme();
render(<App />, document.getElementById('app')!);
