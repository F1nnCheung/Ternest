const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.TERNEST_TEST_PROFILE || !path.isAbsolute(process.env.TERNEST_TEST_PROFILE)) throw new Error('An absolute isolated test profile is required');
fs.mkdirSync(process.env.TERNEST_TEST_PROFILE, { recursive: true });
app.setPath('userData', process.env.TERNEST_TEST_PROFILE);
require('../electron/main.cjs');
