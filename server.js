const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const ADMIN_PIN = '1234';

const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  },
});

const upload = multer({
  storage,
  fileFilter: (req, file, cb) => {
    const allowed = [
      '.mp3',
      '.wav',
      '.ogg',
      '.m4a',
      '.png',
      '.jpg',
      '.jpeg',
      '.gif',
      '.webp',
      '.mp4',
      '.webm',
      '.mov',
    ];
    cb(null, allowed.includes(path.extname(file.originalname).toLowerCase()));
  },
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Proxy WHEP nativo para OBS
app.post('/whep', (req, res) => {
  let bodyData = '';
  req.on('data', (chunk) => {
    bodyData += chunk;
  });
  req.on('end', () => {
    const options = {
      hostname: 'localhost',
      port: 8889,
      path: '/mystream/whep',
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
        'Content-Length': Buffer.byteLength(bodyData),
      },
    };

    const proxyReq = http.request(options, (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    });

    proxyReq.on('error', (err) => {
      console.error('Error en proxy WHEP:', err);
      res.status(500).send('Error conectando con el stream');
    });

    proxyReq.write(bodyData);
    proxyReq.end();
  });
});

app.post('/api/login', (req, res) => {
  const { pin } = req.body;
  if (pin === ADMIN_PIN) {
    res.json({ success: true });
  } else {
    res.status(401).json({ success: false, message: 'PIN incorrecto' });
  }
});

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ success: false });
  res.json({ success: true, url: `/uploads/${req.file.filename}` });
});

let activeItems = [];
let soundBoard = [];
let nextItemId = 1;
let nextSoundId = 1;

function parseYouTubeUrl(url) {
  if (!url) return { url, type: 'youtube_video' };
  let isShort = url.includes('/shorts/');
  let regExp =
    /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|shorts\/|watch\?v=|\&v=)([^#\&\?]*).*/;
  let match = url.match(regExp);
  if (match && match[2].length === 11) {
    const videoId = match[2];
    const embedUrl = `https://www.youtube.com/embed/${videoId}?autoplay=1&mute=0&controls=0&modestbranding=1`;
    return { url: embedUrl, type: isShort ? 'youtube_short' : 'youtube_video' };
  }
  return { url, type: 'youtube_video' };
}

wss.on('connection', (ws) => {
  ws.send(
    JSON.stringify({ type: 'INIT', items: activeItems, sounds: soundBoard })
  );

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'ADD_ITEM') {
        let processedUrl = data.payload.url;
        let mediaType = data.payload.mediaType || 'image';

        if (
          processedUrl.includes('youtube.com') ||
          processedUrl.includes('youtu.be')
        ) {
          const parsed = parseYouTubeUrl(processedUrl);
          processedUrl = parsed.url;
          mediaType = parsed.type;
        } else if (
          processedUrl.endsWith('.mp4') ||
          processedUrl.endsWith('.webm') ||
          processedUrl.endsWith('.mov')
        ) {
          mediaType = 'video';
        }

        activeItems.push({
          id: nextItemId++,
          url: processedUrl,
          mediaType: mediaType,
          width: data.payload.width || 350,
          opacity: 1, // Por defecto opacidad completa (100%)
          x: data.payload.x || 1000,
          y: data.payload.y || 600,
        });
        broadcast({ type: 'UPDATE', items: activeItems });
      } else if (data.type === 'UPDATE_ITEM_POS') {
        const item = activeItems.find((i) => i.id === data.payload.id);
        if (item) {
          item.x = data.payload.x;
          item.y = data.payload.y;
          broadcast({ type: 'UPDATE', items: activeItems });
        }
      } else if (data.type === 'UPDATE_ITEM_SIZE') {
        const item = activeItems.find((i) => i.id === data.payload.id);
        if (item) {
          item.width = data.payload.width;
          broadcast({ type: 'UPDATE', items: activeItems });
        }
      } else if (data.type === 'UPDATE_ITEM_OPACITY') {
        const item = activeItems.find((i) => i.id === data.payload.id);
        if (item) {
          item.opacity = data.payload.opacity;
          broadcast({ type: 'UPDATE', items: activeItems });
        }
      } else if (data.type === 'REMOVE_ITEM') {
        activeItems = activeItems.filter((i) => i.id !== data.payload.id);
        broadcast({ type: 'UPDATE', items: activeItems });
      } else if (data.type === 'CLEAR') {
        activeItems = [];
        broadcast({ type: 'UPDATE', items: activeItems });
      } else if (data.type === 'ADD_SOUND') {
        soundBoard.push({
          id: nextSoundId++,
          name: data.payload.name,
          url: data.payload.url,
          volume: 1,
        });
        broadcast({ type: 'SOUND_UPDATE', sounds: soundBoard });
      } else if (data.type === 'REMOVE_SOUND') {
        soundBoard = soundBoard.filter((s) => s.id !== data.payload.id);
        broadcast({ type: 'SOUND_UPDATE', sounds: soundBoard });
      } else if (data.type === 'PLAY_SOUND') {
        broadcast({
          type: 'SOUND',
          url: data.payload.url,
          volume: data.payload.volume ?? 1,
        });
      } else if (data.type === 'STOP_SOUND') {
        broadcast({ type: 'STOP_SOUND' });
      }
    } catch (e) {
      console.error(e);
    }
  });
});

function broadcast(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}

server.listen(PORT, () => {
  console.log(`Servidor activo en http://localhost:${PORT}`);
});
