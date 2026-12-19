import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const coreDir = path.join(rootDir, 'ygopro-core');
const outDir = path.join(rootDir, 'native');
const objDir = path.join(outDir, 'build');

fs.mkdirSync(objDir, { recursive: true });

const luaSources = [
  'lapi.c', 'lauxlib.c', 'lbaselib.c', 'lcode.c', 'lctype.c',
  'ldebug.c', 'ldo.c', 'ldump.c', 'lfunc.c', 'lgc.c',
  'liolib.c', 'llex.c', 'lmathlib.c', 'lmem.c', 'lobject.c',
  'lopcodes.c', 'lparser.c', 'lstate.c', 'lstring.c', 'lstrlib.c',
  'ltable.c', 'ltablib.c', 'ltm.c', 'lundump.c', 'lvm.c', 'lzio.c'
].map((f) => path.join(coreDir, 'lua', 'src', f));

const ocgSources = [
  'card.cpp', 'duel.cpp', 'effect.cpp', 'field.cpp', 'interpreter.cpp',
  'libcard.cpp', 'libdebug.cpp', 'libduel.cpp', 'libeffect.cpp', 'libgroup.cpp',
  'ocgapi.cpp', 'operations.cpp', 'playerop.cpp', 'processor.cpp',
  'processor_visit.cpp', 'scriptlib.cpp'
].map((f) => path.join(coreDir, f));

if (process.platform === 'win32') {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Microsoft Visual Studio',
    'Installer',
    'vswhere.exe'
  );
  if (!fs.existsSync(vswhere)) {
    throw new Error(`vswhere.exe not found at ${vswhere}. Install Visual Studio Build Tools C++.`);
  }
  const vsPath = execFileSync(vswhere, ['-latest', '-products', '*', '-property', 'installationPath'], {
    encoding: 'utf8',
  }).trim();
  const vcvars = path.join(vsPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
  if (!fs.existsSync(vcvars)) {
    throw new Error(`vcvars64.bat not found at ${vcvars}`);
  }

  const luaConfHeader = path.join(coreDir, 'lua', 'luaconf-customize.h');
  const luaInclude = path.join(coreDir, 'lua', 'src');
  const dllOut = path.join(outDir, 'ocgcore.dll');
  const luaObjDir = path.join(objDir, 'lua');
  const ocgObjDir = path.join(objDir, 'ocg');
  fs.mkdirSync(luaObjDir, { recursive: true });
  fs.mkdirSync(ocgObjDir, { recursive: true });

  const q = (p) => `"${p.replace(/\\/g, '/')}"`;
  const luaCmd = [
    'cl', '/nologo', '/c', '/MP', '/O2', '/MT', '/EHsc', '/TP', '/W0',
    `/I${q(luaInclude)}`,
    `/FI${q(luaConfHeader)}`,
    `/Fo${q(luaObjDir + '/')}`,
    ...luaSources.map(q),
  ].join(' ');

  const ocgCmd = [
    'cl', '/nologo', '/c', '/MP', '/O2', '/MT', '/EHsc', '/std:c++17', '/GR-',
    '/DWIN32', '/D_WIN32', '/DNOMINMAX', '/DNDEBUG', '/DOCGCORE_EXPORT_FUNCTIONS',
    `/I${q(coreDir)}`,
    `/I${q(luaInclude)}`,
    `/Fo${q(ocgObjDir + '/')}`,
    ...ocgSources.map(q),
  ].join(' ');

  const linkCmd = [
    'link', '/nologo', '/DLL',
    `/OUT:${q(dllOut)}`,
    q(path.join(luaObjDir, '*.obj')),
    q(path.join(ocgObjDir, '*.obj')),
  ].join(' ');

  const batFile = path.join(objDir, 'compile_ocgcore.bat');
  fs.writeFileSync(
    batFile,
    `@echo off\r\ncall "${vcvars}" >nul\r\nif errorlevel 1 exit /b 1\r\n${luaCmd}\r\nif errorlevel 1 exit /b 1\r\n${ocgCmd}\r\nif errorlevel 1 exit /b 1\r\n${linkCmd}\r\n`,
    'utf8'
  );

  console.log('[build-ocgcore] Compiling ocgcore.dll with MSVC x64...');
  execFileSync('cmd.exe', ['/c', batFile], { stdio: 'inherit' });
  console.log(`[build-ocgcore] Built successfully: ${dllOut}`);
} else {
  const soOut = path.join(outDir, process.platform === 'darwin' ? 'libocgcore.dylib' : 'libocgcore.so');
  const luaConfHeader = path.join(coreDir, 'lua', 'luaconf-customize.h');
  const luaInclude = path.join(coreDir, 'lua', 'src');
  const luaObjDir = path.join(objDir, 'lua');
  fs.mkdirSync(luaObjDir, { recursive: true });

  console.log(`[build-ocgcore] Compiling ${path.basename(soOut)} with g++...`);
  for (const src of luaSources) {
    const obj = path.join(luaObjDir, path.basename(src, '.c') + '.o');
    execFileSync('g++', ['-O3', '-fPIC', '-x', 'c++', '-I', luaInclude, '-include', luaConfHeader, '-c', src, '-o', obj], {
      stdio: 'inherit',
    });
  }
  const luaObjs = fs.readdirSync(luaObjDir).filter((f) => f.endsWith('.o')).map((f) => path.join(luaObjDir, f));
  execFileSync(
    'g++',
    [
      '-O3', '-shared', '-fPIC', '-std=c++17', '-fno-rtti', '-fvisibility=hidden',
      '-DNDEBUG', '-DOCGCORE_EXPORT_FUNCTIONS',
      '-I', coreDir, '-I', luaInclude,
      ...ocgSources,
      ...luaObjs,
      '-o', soOut,
    ],
    { stdio: 'inherit' }
  );
  console.log(`[build-ocgcore] Built successfully: ${soOut}`);
}
