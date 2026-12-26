import { render } from 'preact';
import { SettingsApp } from './SettingsApp';
import { startTheme } from '../theme/page';

startTheme();
render(<SettingsApp />, document.getElementById('app')!);
