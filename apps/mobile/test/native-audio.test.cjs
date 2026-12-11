const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const ts = require('typescript');

function load(source, dependencies) {
  const compiled = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', compiled)(name => {
    assert.ok(name in dependencies, `unexpected dependency: ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
}

test('native recording receives explicit MPEG-4/AAC options through the Expo platform conversion', async () => {
  const sdk = resolve(require.resolve('expo-audio/package.json'), '..');
  const { createRecordingOptions } = load(resolve(sdk, 'src/utils/options.ts'), {
    expo: { Platform: { OS: 'android' } },
  });
  let prepared;
  class Recorder {
    constructor(options) { this.options = options; }
    addListener() { return { remove() {} }; }
    async prepareToRecordAsync(options) {
      // Expo's public method converts platform options before calling the native recorder.
      prepared = options ? createRecordingOptions(options) : this.options;
      assert.equal(prepared.outputFormat, 'mpeg4');
      assert.equal(prepared.audioEncoder, 'aac');
    }
  }
  const { NativeAudio } = load(resolve(__dirname, '../src/native-audio.ts'), {
    'expo-audio': {
      AudioModule: { AudioRecorder: Recorder },
      RecordingPresets: { HIGH_QUALITY: {
        extension: '.m4a', sampleRate: 44100, numberOfChannels: 2, bitRate: 128000,
        android: { outputFormat: 'mpeg4', audioEncoder: 'aac' },
      } },
      requestRecordingPermissionsAsync: async () => ({ granted: true }),
      setAudioModeAsync: async () => {},
    },
    'expo-file-system': {},
  });
  const audio = new NativeAudio(message => assert.fail(message));
  await audio.prepare();
  assert.equal(prepared.sampleRate, 24000);
  assert.equal(prepared.numberOfChannels, 1);
  assert.equal(prepared.bitRate, 64000);
});
