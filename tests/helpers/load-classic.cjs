const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Loads classic (non-module) scripts and returns one expression evaluated in the realm.
// `requires` mirrors what the real HTML page or importScripts call loads first, so a file
// that depends on a shared classic script (e.g. lib/envelope.js) gets it in the same realm
// instead of each test re-implementing it.
function loadClassic(file, className, globals = {}, context = null, requires = []) {
    const projectDir = path.resolve(__dirname, '../..');
    // VM loads trusted repository code for tests; it is not a security sandbox.
    // Passing a context lets a test share one realm when the code under test
    // compares object identity, which does not survive the VM boundary.
    // NOTE: `process` must reach the realm on both paths. Stryker's instrumented code reads
    // the active mutant id from globalThis.process.env; without it the mutation run silently
    // reports every mutant as survived.
    if (context) Object.assign(context, globals, { process });
    const realm = context || vm.createContext({ ...globals, process });
    for (const required of requires) {
        const requiredPath = path.join(projectDir, required);
        const requiredSource = fs.readFileSync(requiredPath, 'utf8');
        new vm.Script(requiredSource, { filename: requiredPath }).runInContext(realm);
    }
    // NOTE: the VM filename must be absolute, or node:test coverage filters cannot match
    // scripts loaded through this helper and src/ reports as empty.
    const absFile = path.join(projectDir, file);
    const source = fs.readFileSync(absFile, 'utf8');
    new vm.Script(source, { filename: absFile }).runInContext(realm);
    return vm.runInContext(className, realm);
}

module.exports = { loadClassic };
