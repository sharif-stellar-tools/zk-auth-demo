const fs = require('fs');

module.exports = async function globalTeardown() {
  const shimDir = process.env.__CIRCOM_SHIM_DIR;
  if (shimDir && fs.existsSync(shimDir)) {
    fs.rmSync(shimDir, { recursive: true, force: true });
  }
};
