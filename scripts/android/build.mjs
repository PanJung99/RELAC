import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const projectDirectory = resolve(scriptDirectory, '../..');
const mobileDirectory = resolve(projectDirectory, 'apps/mobile');

export function resolveAndroidSdk(env = process.env, configPath = resolve(scriptDirectory, 'local.json')) {
  let sdk = env.ANDROID_HOME?.trim();
  let source = 'ANDROID_HOME';
  if (!sdk) {
    if (!existsSync(configPath)) {
      throw new Error('请设置 ANDROID_HOME，或复制 scripts/android/local.example.json 为 local.json 并填写 androidSdk。');
    }
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    sdk = config.androidSdk;
    source = configPath;
    if (typeof sdk !== 'string' || !sdk.trim()) throw new Error(`${configPath} 中缺少 androidSdk 路径。`);
    sdk = sdk.trim();
  }
  const sdkDirectory = resolve(source === 'ANDROID_HOME' ? process.cwd() : dirname(configPath), sdk);
  if (!existsSync(sdkDirectory) || !statSync(sdkDirectory).isDirectory()) {
    throw new Error(`Android SDK 目录不存在：${sdkDirectory}（来源：${source}）`);
  }
  if (!existsSync(resolve(sdkDirectory, 'platforms'))) {
    throw new Error(`SDK 缺少 platforms 目录，请安装 Android SDK Platform：${sdkDirectory}`);
  }
  return { sdkDirectory, source };
}

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`构建命令失败（${result.signal || result.status}）：${command}`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check')) throw new Error('用法：node scripts/android/build.mjs [--check]');
  const { sdkDirectory, source } = resolveAndroidSdk();
  console.log(`Android SDK：${sdkDirectory}（来源：${source}）`);
  if (args.includes('--check')) return;

  const require = createRequire(resolve(mobileDirectory, 'package.json'));
  const expoCli = resolve(dirname(require.resolve('expo/package.json')), 'bin/cli');
  const env = {
    ...process.env, ANDROID_HOME: sdkDirectory, ANDROID_SDK_ROOT: sdkDirectory, CI: '1',
    CMAKE_BUILD_PARALLEL_LEVEL: '2',
    JAVA_TOOL_OPTIONS: `${process.env.JAVA_TOOL_OPTIONS || ''} -XX:ActiveProcessorCount=2`.trim(),
  };
  run(process.execPath, [expoCli, 'prebuild', '--platform', 'android', '--no-install'], mobileDirectory, env);

  const androidDirectory = resolve(mobileDirectory, 'android');
  const propertiesPath = resolve(androidDirectory, 'local.properties');
  const properties = existsSync(propertiesPath) ? readFileSync(propertiesPath, 'utf8') : '';
  const sdkValue = sdkDirectory.replaceAll('\\', '/').replace(/[^\x20-\x7e]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
  writeFileSync(propertiesPath, `${properties.replace(/^sdk\.dir\s*[=:].*(?:\r?\n|$)/gm, '').trimEnd()}\nsdk.dir=${sdkValue}\n`);

  if (process.platform === 'win32') {
    run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'gradlew.bat assembleRelease --no-daemon --max-workers=2 --no-parallel -Pkotlin.compiler.execution.strategy=in-process'], androidDirectory, env);
  } else {
    run('sh', ['./gradlew', 'assembleRelease', '--no-daemon', '--max-workers=2', '--no-parallel', '-Pkotlin.compiler.execution.strategy=in-process'], androidDirectory, env);
  }

  const outputDirectory = resolve(projectDirectory, 'dist/android');
  mkdirSync(outputDirectory, { recursive: true });
  const output = resolve(outputDirectory, 'relac.apk');
  copyFileSync(resolve(androidDirectory, 'app/build/outputs/apk/release/app-release.apk'), output);
  console.log(`APK：${output}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
