import { render } from 'preact';
import { App } from './App';
import { holdPanelPorts } from './api';

// Held from page load, not from a Preact effect: effects wait for a paint, and a panel that is not painted yet must
// still hold its tab port.
holdPanelPorts();

render(<App />, document.getElementById('app')!);
