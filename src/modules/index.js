// The one place modules are registered. To add a module: write one file in
// projections/, structures/ or colour/ and add one import + one line below.

import { register } from './registry.js';

import section from './projections/section.js';
import ewald from './projections/ewald.js';
import shell from './projections/shell.js';
import polar from './projections/polar.js';

import periodic from './structures/periodic.js';
import single from './structures/single.js';
import quasi from './structures/quasi.js';

import channels from './colour/channels.js';
import ink from './colour/ink.js';
import phase from './colour/phase.js';
import interference from './colour/interference.js';

[section, ewald, shell, polar, periodic, single, quasi, channels, ink, phase, interference].forEach(register);

export * from './registry.js';
