/* Build Revo Android APK with the raw build-tools pipeline (no Gradle). */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TC = join(root, 'toolchain');
const JDK = join(TC, 'jdk-17.0.21.1+2', 'bin');
const BT = join(TC, 'android-14');
const AJ = join(TC, 'android-34', 'android.jar');
const APP = join(root, 'app');
const BUILD = join(root, 'build');
const DIST = join(root, 'dist');
const KS = join(root, '.secrets', 'revo.keystore');

function sh(cmd, opts = {}) {
  console.log('> ' + cmd.slice(0, 160));
  execSync(cmd, { stdio: 'inherit', shell: true, cwd: root, timeout: 300000, ...opts });
}

for (const p of [JDK + '\\java.exe', BT + '\\aapt2.exe', AJ, APP + '\\AndroidManifest.xml']) {
  if (!existsSync(p)) { console.error('MISSING: ' + p); process.exit(1); }
}
mkdirSync(join(root, '.secrets'), { recursive: true });
mkdirSync(BUILD, { recursive: true });
mkdirSync(DIST, { recursive: true });

// 0. keystore
if (!existsSync(KS)) {
  sh('"' + JDK + '\\keytool.exe" -genkeypair -keystore "' + KS + '" -alias revo -keyalg RSA -keysize 2048 -validity 10000 -storepass revo2024 -keypass revo2024 -dname CN=Revo');
}

// 1. clean
rmSync(join(BUILD, 'classes'), { recursive: true, force: true });
rmSync(join(BUILD, 'dex'), { recursive: true, force: true });
rmSync(join(BUILD, 'res.zip'), { force: true });
rmSync(join(BUILD, 'base.apk'), { force: true });
rmSync(join(BUILD, 'aligned.apk'), { force: true });
mkdirSync(join(BUILD, 'classes'), { recursive: true });
mkdirSync(join(BUILD, 'dex'), { recursive: true });

// 2. compile resources
sh('"' + BT + '\\aapt2.exe" compile --dir "' + APP + '\\res" -o "' + BUILD + '\\res.zip"');

// 3. link
mkdirSync(join(BUILD, "gen"), { recursive: true });
sh('"' + BT + '\\aapt2.exe" link -o "' + BUILD + '\\base.apk" -I "' + AJ + '" --manifest "' + APP + '\\AndroidManifest.xml" "' + BUILD + '\\res.zip" --auto-add-overlay --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 0.1.0 --java "' + BUILD + '\\gen"');

// 4. javac (every source under app/java, flat package com.revo.app)
const srcDir = join(APP, 'java', 'com', 'revo', 'app');
const javaFiles = readdirSync(srcDir).filter(f => f.endsWith('.java')).map(f => '"' + join(srcDir, f) + '"');
javaFiles.push('"' + join(BUILD, "gen", "com", "revo", "app", "R.java") + '"');
sh('"' + JDK + '\\javac.exe" -encoding UTF-8 -source 8 -target 8 -Xlint:-options -classpath "' + AJ + '" -d "' + BUILD + '\\classes" ' + javaFiles.join(' '));

// 5. d8 (an @argfile avoids the Windows command-line length limit)
const classesDir = join(BUILD, 'classes', 'com', 'revo', 'app');
const classFiles = readdirSync(classesDir).filter(f => f.endsWith('.class')).map(f => '"' + join(classesDir, f).replaceAll('\\', '/') + '"');
const d8Args = ['-cp', '"' + join(BT, 'lib', 'd8.jar').replaceAll('\\', '/') + '"', 'com.android.tools.r8.D8', '--release', '--lib', '"' + AJ.replaceAll('\\', '/') + '"', '--output', '"' + join(BUILD, 'dex').replaceAll('\\', '/') + '"', ...classFiles];
writeFileSync(join(BUILD, 'd8-args.txt'), d8Args.join('\n'));
sh('"' + JDK + '\\java.exe" @"' + join(BUILD, 'd8-args.txt') + '"');

// 6. add classes.dex to apk
sh('"' + JDK + '\\jar.exe" uf "' + BUILD + '\\base.apk" -C "' + BUILD + '\\dex" classes.dex');

// 7. zipalign
sh('"' + BT + '\\zipalign.exe" -f 4 "' + BUILD + '\\base.apk" "' + BUILD + '\\aligned.apk"');

// 8. sign
const outApk = join(DIST, 'Revo-0.1.0.apk');
sh('"' + JDK + '\\java.exe" -cp "' + BT + '\\lib\\apksigner.jar" com.android.apksigner.ApkSignerTool sign --ks "' + KS + '" --ks-key-alias revo --ks-pass pass:revo2024 --key-pass pass:revo2024 --out "' + outApk + '" "' + BUILD + '\\aligned.apk"');

// 9. verify
sh('"' + JDK + '\\java.exe" -cp "' + BT + '\\lib\\apksigner.jar" com.android.apksigner.ApkSignerTool verify --print-certs "' + outApk + '"');
console.log('APK:', outApk, Math.round(statSync(outApk).size / 1024) + 'KB');
