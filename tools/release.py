"""Build deterministic PageWeave archives using reviewed files only."""
import json
import re
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = re.compile(
    r'(?i)(?:[a-z]:[\\/]+users[\\/]|/(?:home|Users)/[^/\s]+/|'
    r'-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|gh[pousr]_[\w]{30,}|'
    r'sk-[a-zA-Z0-9_-]{30,}|Bearer\s+[a-zA-Z0-9._-]{24,}|'
    r'(?<!\d)1[3-9]\d{9}(?!\d))'
)


def checked(name):
    path = ROOT / name
    if not path.is_file() or path.resolve().relative_to(ROOT).as_posix() != name:
        raise ValueError(f'Unexpected path: {name}')
    data = path.read_bytes()
    if name in {'icons/16.png', 'icons/32.png', 'icons/48.png', 'icons/128.png'}:
        if not data.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError(name)
    else:
        if name not in {'.gitignore', 'manifest.json', 'LICENSE'} and path.suffix not in {
            '.js', '.mjs', '.html', '.css', '.md', '.py', '.ps1', '.txt'
        }:
            raise ValueError(f'Unsupported release file: {name}')
        if PRIVATE.search(data.decode('utf8')):
            raise ValueError(f'Review possible private data in {name}')
    return data


def main():
    names = (ROOT / 'tools/release-files.txt').read_text(encoding='utf8').splitlines()
    if not names or len(set(names)) != len(names):
        raise ValueError('Empty or duplicate release entries')
    files = {name: checked(name) for name in names}
    version = json.loads(files['manifest.json'])['version']
    if not re.fullmatch(r'\d+(?:\.\d+){1,3}', version):
        raise ValueError('Invalid version')
    out = ROOT / 'dist'
    if out.resolve() != out:
        raise ValueError('Unexpected output directory')
    out.mkdir(exist_ok=True)
    for kind in ('extension', 'source'):
        target = out / f'PageWeave-{version}-{kind}.zip'
        temp = target.with_suffix('.tmp')
        with ZipFile(temp, 'x') as archive:
            for name, data in files.items():
                if kind == 'extension' and (name.startswith(('tests/', 'tools/')) or name == '.gitignore'):
                    continue
                archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
        temp.replace(target)
        print(target.name, len(archive.namelist()), 'files')


if __name__ == '__main__':
    main()
