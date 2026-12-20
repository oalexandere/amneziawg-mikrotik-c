/* RouterOS не проверяет сертификат в /tool/fetch по умолчанию. Важно проверить
 * каждую команду, а не наличие check-certificate где-нибудь в скрипте: список
 * RU скачивается в два запроса, а потом выполняется через /import.
 *
 * На CHR 7.25.3 проверено отдельно: если сертификат не прошёл проверку при
 * загрузке файла, прежний кеш остался на месте. Если при запросе версии —
 * исправный контейнер не перекачивается. Здесь проверяем сами команды без сети.
 *
 * npm install jsdom && node tests/conf3.0-https.test.js
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let fails = 0, passes = 0;
function ok(name, cond, extra) {
    if (cond) { passes++; console.log('  PASS  ' + name); }
    else { fails++; console.log('  FAIL  ' + name + (extra ? ': ' + extra : '')); }
}
function page(file, url) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'docs', file), 'utf8');
    return new JSDOM(html, { runScripts: 'dangerously', url: url || 'https://example.invalid/' }).window;
}

// У -ru-update всё тело упаковано в source="...\n...". Разделяем строки до
// проверки, иначе флаг у второго запроса скроет его отсутствие у первого.
function fetches(name, script, count) {
    const lines = script.split(/\n|\\n/).filter(l => /\/tool[ /]fetch\s/.test(l));
    ok(name + ': число загрузок', lines.length === count, lines.length + ' != ' + count);
    lines.forEach((line, i) => {
        ok(name + ': проверка сертификата ' + (i + 1),
           /\scheck-certificate=yes(?:\s|\]|$)/.test(line), line.trim());
    });
}

console.log('=== HTTPS в скриптах RouterOS ===');
const P = 'awg-proxy-1';
const w = page('conf3.0.html');
function ru(win) {
    return win.buildNonRuScenario(P, [], 'CloudFlare', '198.51.100.1', 'disk1', 'container').join('\n');
}
const list = ru(w);
fetches('RU: описание релиза и сам файл', list, 2);
const checkUrl = list.indexOf('[:pick \\$assetUrl 0 8] != \\"https://\\") do={ :error');
ok('ссылка из ответа API проверяется до скачивания файла',
   checkUrl >= 0 && checkUrl < list.indexOf('/tool/fetch url=\\$assetUrl'));

const install = w.buildImageSetupLines(P, 'disk1').join('\n');
const update = w.buildUpdateScriptSource(P);
fetches('установка: версия и запасной архив', install, 2);
fetches('обновление: версия', update, 1);

// На 7.18 параметра у /container нет. Команда разбирается только на 7.22+,
// переменные внутри :parse должны дожить до вызова функции.
for (const [name, script, dir] of [['установка', install, 'rootDir'], ['пересборка', update, 'rootDirOrig']]) {
    const line = script.split('\n').find(l => l.includes('/container/add remote-image=')) || '';
    ok(name + ': проверка при загрузке из реестра',
       line.includes('[:parse "/container/add remote-image=\\$img ') &&
       line.includes('root-dir=\\$' + dir + ' ') &&
       line.includes(' check-certificate=yes"]; $regCmd img=$img ' + dir + '=$' + dir), line);
}
ok('переход с файла на реестр включает проверку сразу при смене образа',
   update.includes('[:parse "/container/set \\$cid remote-image=\\$img check-certificate=yes"]; $regCmd cid=$cid img=$img'));
const pull = update.indexOf(':if ($doPull) do={');
const disabled = update.indexOf('[/container/get $cid check-certificate] != true');
const enable = update.indexOf('[:parse "/container/set \\$cid check-certificate=yes"]; $regCmd cid=$cid');
ok('старая установка: перед repull проверка включается, только если была выключена',
   pull >= 0 && pull < disabled && disabled < enable && enable < update.indexOf('/container/repull $cid'));

const mirror = page('conf3.0.html', 'https://example.gitlab.io/awg/');
fetches('зеркало без реестра: архив', mirror.buildImageSetupLines(P, 'disk1').join('\n'), 1);
w.document.getElementById('offline-enable').checked = true;
fetches('офлайн: установка', w.buildImageSetupLines(P, 'disk1').join('\n'), 0);
fetches('офлайн: список RU', ru(w), 0);

// Старая страница по-прежнему опубликована. В ней два разных установщика.
const old = page('configurator.html');
const parsed = old.parseConf([
    '[Interface]', 'PrivateKey = ' + 'A'.repeat(43) + '=', 'Address = 10.13.13.2/32',
    '[Peer]', 'PublicKey = ' + 'B'.repeat(43) + '=', 'Endpoint = 198.51.100.1:443',
    'AllowedIPs = 0.0.0.0/0'
].join('\n'));
fetches('старый конфигуратор: список RU', ru(old), 1);
fetches('старый конфигуратор: клиент', old.buildCommands(parsed, 'disk1', P, old.getTunnelNetwork(P), 'non-ru'), 1);
fetches('старый конфигуратор: сервер', old.buildContainerDownload(P, 'disk1', []).join('\n'), 1);

console.log('');
console.log(passes + '/' + (passes + fails) + ' checks passed');
process.exit(fails ? 1 : 0);
