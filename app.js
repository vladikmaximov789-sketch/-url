// сервис сокращения ссылок
// node.js + express + nedb (встроенная nosql-база, апи как у mongodb,
// но ничего устанавливать и запускать не надо - база просто лежит файлом рядом)

const express = require('express');
const crypto = require('crypto');
const Datastore = require('@seald-io/nedb');

const app = express();

// порт и адрес, который подставляем в короткие ссылки
const PORT = 3000;
const BASE_URL = 'http://localhost:' + PORT;

// при перезапуске сервера данные не пропадают, они хранятся в links.db
const db = new Datastore({ filename: 'links.db', autoload: true });

// генерируем случайный код из букв и цифр
function makeCode(length) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i++) {
    code += alphabet[crypto.randomInt(alphabet.length)];
  }
  return code;
}

// ищем свободный код, пока не найдём тот, которого ещё нет в базе
async function getFreeCode() {
  let code;
  do {
    code = makeCode(6);
  } while ((await db.countAsync({ code: code })) > 0);
  return code;
}

// проверяем, что ссылка похожа на настоящую
// ithub.ru - валидный, 12345 - нет
function isValidUrl(str) {
  if (typeof str !== 'string' || str.trim() === '') return false;

  let raw = str.trim();

  // если протокол не написали, добавляем http сами, иначе nwe url сломается 
  if (!/^https?:\/\//i.test(raw)) {
    raw = 'http://' + raw;
  }

  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    return false;
  }

  const host = url.hostname;

  // домен должен быть с точкой (или localhost), иначе это не ссылка на сайт
  if (host !== 'localhost' && !host.includes('.')) return false;

  // отсеиваем просто набор цифр типа 12345, а вот ip-адрес (192.168.0.1) пусть будет валидным
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(host) && /^\d+$/.test(host.replace(/\./g, ''))) {
    return false;
  }

  return true;
}

// приводим ссылку к одному виду, чтобы ithub.ru и http://ithub.ru считались одной ссылкой
function normalizeUrl(str) {
  let raw = str.trim();
  if (!/^https?:\/\//i.test(raw)) {
    raw = 'http://' + raw;
  }
  const url = new URL(raw);
  // собираем обратно без лишнего слэша в конце, чтобы не плодить дубли в базе
  return url.origin + (url.pathname === '/' ? '' : url.pathname) + url.search;
}

// короткая ссылка целиком, её и отдаём в json
function shortUrl(code) {
  return BASE_URL + '/' + code;
}

//                        РОУТЫ

// /create?url=... - сокращаем ссылку, если её ещё нет в базе
app.get('/create', async (req, res) => {
  const raw = req.query.url;

  try {
    if (!isValidUrl(raw)) {
      // ссылка кривая - в базу ничего не пишем, отдаём неудачу
      return res.json({ original: raw, created: false });
    }

    const url = normalizeUrl(raw);
    const existing = await db.findOneAsync({ original: url });

    if (existing) {
      // такая ссылка уже сокращалась - ничего не делаем, просто показываем её короткую версию
      return res.json({ original: raw, short: shortUrl(existing.code), created: null });
    }

    const code = await getFreeCode();
    await db.insertAsync({ original: url, code: code });

    res.json({ original: raw, short: shortUrl(code), created: true });
  } catch (e) {
    // что-то сломалось на нашей стороне
    res.json({ original: raw, created: false });
  }
});

// /refresh?url=... - выдаём новый код вместо старого
app.get('/refresh', async (req, res) => {
  const raw = req.query.url;

  try {
    if (!isValidUrl(raw)) {
      return res.json({ original: raw, refresh: false });
    }

    const url = normalizeUrl(raw);
    const found = await db.countAsync({ original: url });

    if (found === 0) {
      // такого урла в базе нет, обновлять нечего
      return res.json({ original: raw, refresh: null });
    }

    // старые коды больше не работают - убираем их и выдаём один новый
    await db.removeAsync({ original: url }, { multi: true });
    const code = await getFreeCode();
    await db.insertAsync({ original: url, code: code });

    res.json({ original: raw, short: shortUrl(code), refresh: true });
  } catch (e) {
    res.json({ original: raw, refresh: false });
  }
});

// /alias?url=... - добавляем ещё один код для той же ссылки, старые остаются жить
app.get('/alias', async (req, res) => {
  const raw = req.query.url;

  try {
    if (!isValidUrl(raw)) {
      return res.json({ original: raw, alias: false });
    }

    const url = normalizeUrl(raw);
    const found = await db.countAsync({ original: url });

    if (found === 0) {
      // урла в базе нет - тогда делаем то же самое, что и /create
      const code = await getFreeCode();
      await db.insertAsync({ original: url, code: code });
      return res.json({ original: raw, short: shortUrl(code), created: true });
    }

    const code = await getFreeCode();
    await db.insertAsync({ original: url, code: code });

    res.json({ original: raw, short: shortUrl(code), alias: true });
  } catch (e) {
    res.json({ original: raw, alias: false });
  }
});

// /remove?url=... - удаляем все записи, связанные с этим урлом
app.get('/remove', async (req, res) => {
  const raw = req.query.url;

  try {
    if (!isValidUrl(raw)) {
      return res.json({ original: raw, deleted: false });
    }

    const url = normalizeUrl(raw);
    const found = await db.countAsync({ original: url });

    if (found === 0) {
      // удалять нечего
      return res.json({ original: raw, deleted: null });
    }

    await db.removeAsync({ original: url }, { multi: true });

    res.json({ original: raw, deleted: true });
  } catch (e) {
    res.json({ original: raw, deleted: false });
  }
});

// главная страница - просто маленькая памятка, чтобы в браузере не было пустоты
app.get('/', (req, res) => {
  res.send('сервис сокращения ссылок работает. пример: /create?url=ithub.ru');
});

// переадресация по короткому коду
// этот роут стоит последним, поэтому он не перебивает /create /refresh и другие
app.get('/:code', async (req, res) => {
  try {
    const rec = await db.findOneAsync({ code: req.params.code });

    if (!rec) {
      return res.status(404).send('такой короткой ссылки нет');
    }

    // 302 - временная переадресация, браузер сам перейдёт на оригинал
    res.redirect(302, rec.original);
  } catch (e) {
    res.status(500).send('ошибка сервера');
  }
});

app.listen(PORT, () => {
  console.log('сервис сокращения ссылок запущен: ' + BASE_URL);
});
