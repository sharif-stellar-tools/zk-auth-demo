const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');

module.exports = async function globalSetup() {
  try {
    execSync('which circom', { stdio: 'ignore' });
    return;
  } catch {
    // Native circom not found in PATH; fall back to local circom2 devDependency
  }

  const circom2Bin = path.resolve(__dirname, '../node_modules/.bin/circom2');
  if (fs.existsSync(circom2Bin)) {
    const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'circom-shim-'));
    fs.symlinkSync(fs.realpathSync(circom2Bin), path.join(shimDir, 'circom'));
    process.env.PATH = `${shimDir}${path.delimiter}${process.env.PATH || ''}`;
    process.env.__CIRCOM_SHIM_DIR = shimDir;
  }
};
