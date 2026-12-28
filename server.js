const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const SECRET = process.env.JWT_SECRET || 'change-me';
const db = new DatabaseSync('social.db');
const maxImageBytes = 5 * 1024 * 1024;
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL, bio TEXT DEFAULT '', created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS posts(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL, image_path TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS likes(
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, post_id));
CREATE TABLE IF NOT EXISTS follows(
  follower_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  following_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY(follower_id, following_id), CHECK(follower_id != following_id));
`);
if (!db.prepare('PRAGMA table_info(posts)').all().some(column => column.name === 'image_path'))
  db.exec('ALTER TABLE posts ADD COLUMN image_path TEXT');

const app = express();
app.use(express.json({ limit: '7mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Auth middleware
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  try { req.user = jwt.verify(h.replace('Bearer ', ''), SECRET); } catch { req.user = null; }
  next();
}
const required = (req, res, next) =>
  req.user ? next() : res.status(401).json({ error: 'Login required' });
app.use('/api', auth);

const token = u => jwt.sign({ id: u.id, username: u.username }, SECRET, { expiresIn: '7d' });

// Register / login
app.post('/api/register', (req, res) => {
  const { username, password } = req.body;
  if (!/^\w{3,20}$/.test(username || '') || (password || '').length < 6)
    return res.status(400).json({ error: 'Username 3-20 chars; password min 6 chars' });
  try {
    const r = db.prepare('INSERT INTO users(username,password) VALUES(?,?)')
      .run(username, bcrypt.hashSync(password, 10));
    res.json({ token: token({ id: Number(r.lastInsertRowid), username }), username });
  } catch { res.status(409).json({ error: 'Username taken' }); }
});

app.post('/api/login', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(req.body.username || '');
  if (!u || !bcrypt.compareSync(req.body.password || '', u.password))
    return res.status(401).json({ error: 'Invalid credentials' });
  res.json({ token: token(u), username: u.username });
});

// Posts query helper
const postSQL = `
SELECT p.id, p.content, p.image_path AS image, p.created_at, u.username,
  (SELECT COUNT(*) FROM likes WHERE post_id=p.id) AS likes,
  (SELECT COUNT(*) FROM comments WHERE post_id=p.id) AS comments,
  EXISTS(SELECT 1 FROM likes WHERE post_id=p.id AND user_id=@me) AS liked
FROM posts p JOIN users u ON u.id=p.user_id`;

app.get('/api/feed', (req, res) => {
  const me = req.user ? req.user.id : 0;
  const where = req.query.scope === 'following' && me
    ? 'WHERE p.user_id IN (SELECT following_id FROM follows WHERE follower_id=@me) OR p.user_id=@me' : '';
  res.json(db.prepare(`${postSQL} ${where} ORDER BY p.id DESC LIMIT 100`).all({ me }));
});

app.post('/api/posts', required, (req, res) => {
  const content = typeof req.body.content === 'string' ? req.body.content.trim() : '';
  const imageData = req.body.image;
  if (content.length > 280) return res.status(400).json({ error: 'Text must be 280 characters or fewer' });
  if (!content && !imageData) return res.status(400).json({ error: 'Add text or an image' });

  let imagePath = null;
  if (imageData !== undefined && imageData !== null && imageData !== '') {
    if (typeof imageData !== 'string') return res.status(400).json({ error: 'Invalid image upload' });
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(imageData);
    if (!match) return res.status(400).json({ error: 'Use a PNG, JPEG, WebP, or GIF image' });

    const image = Buffer.from(match[2], 'base64');
    const mime = match[1];
    const signatures = {
      'image/png': image.length >= 8 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      'image/jpeg': image.length >= 3 && image[0] === 255 && image[1] === 216 && image[2] === 255,
      'image/webp': image.length >= 12 && image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP',
      'image/gif': image.length >= 6 && /^GIF8[79]a$/.test(image.toString('ascii', 0, 6))
    };
    if (image.length > maxImageBytes) return res.status(413).json({ error: 'Images must be 5 MB or smaller' });
    if (!image.length || image.toString('base64') !== match[2] || !signatures[mime])
      return res.status(400).json({ error: 'The uploaded file is not a valid image' });

    const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[mime];
    const filename = `${crypto.randomUUID()}.${extension}`;
    const uploadDir = path.join(__dirname, 'uploads');
    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, filename), image, { flag: 'wx' });
    imagePath = `/uploads/${filename}`;
  }

  let r;
  try {
    r = db.prepare('INSERT INTO posts(user_id,content,image_path) VALUES(?,?,?)')
      .run(req.user.id, content, imagePath);
  } catch (error) {
    if (imagePath) fs.rmSync(path.join(__dirname, imagePath.slice('/uploads/'.length)), { force: true });
    throw error;
  }
  res.json({ id: Number(r.lastInsertRowid) });
});

app.delete('/api/posts/:id', required, (req, res) => {
  const post = db.prepare('SELECT image_path FROM posts WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  const r = db.prepare('DELETE FROM posts WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  if (r.changes && post && post.image_path) {
    try {
      fs.rmSync(path.join(__dirname, 'uploads', path.basename(post.image_path)), { force: true });
    } catch (error) {
      console.error('Could not remove media for deleted post:', error);
    }
  }
  res.status(r.changes ? 200 : 403).json({ ok: !!r.changes });
});

// Likes (toggle)
app.post('/api/posts/:id/like', required, (req, res) => {
  const args = [req.user.id, req.params.id];
  const del = db.prepare('DELETE FROM likes WHERE user_id=? AND post_id=?').run(...args);
  if (!del.changes) {
    try { db.prepare('INSERT INTO likes(user_id,post_id) VALUES(?,?)').run(...args); }
    catch { return res.status(404).json({ error: 'Post not found' }); }
  }
  res.json({ liked: !del.changes,
    likes: db.prepare('SELECT COUNT(*) c FROM likes WHERE post_id=?').get(req.params.id).c });
});

// Comments
app.get('/api/posts/:id/comments', (req, res) => {
  res.json(db.prepare(`SELECT c.id,c.content,c.created_at,u.username FROM comments c
    JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id`).all(req.params.id));
});
app.post('/api/posts/:id/comments', required, (req, res) => {
  const content = (req.body.content || '').trim();
  if (!content || content.length > 280) return res.status(400).json({ error: '1-280 characters' });
  try {
    db.prepare('INSERT INTO comments(post_id,user_id,content) VALUES(?,?,?)')
      .run(req.params.id, req.user.id, content);
    res.json({ ok: true });
  } catch { res.status(404).json({ error: 'Post not found' }); }
});

// Profiles
app.get('/api/users/:username', (req, res) => {
  const me = req.user ? req.user.id : 0;
  const u = db.prepare(`SELECT id,username,bio,created_at,
    (SELECT COUNT(*) FROM follows WHERE following_id=users.id) AS followers,
    (SELECT COUNT(*) FROM follows WHERE follower_id=users.id) AS following,
    EXISTS(SELECT 1 FROM follows WHERE follower_id=? AND following_id=users.id) AS isFollowing
    FROM users WHERE username=?`).get(me, req.params.username);
  if (!u) return res.status(404).json({ error: 'User not found' });
  u.posts = db.prepare(`${postSQL} WHERE p.user_id=@uid ORDER BY p.id DESC`).all({ me, uid: u.id });
  res.json(u);
});

app.put('/api/me', required, (req, res) => {
  db.prepare('UPDATE users SET bio=? WHERE id=?').run((req.body.bio || '').slice(0, 160), req.user.id);
  res.json({ ok: true });
});

app.post('/api/users/:username/follow', required, (req, res) => {
  const t = db.prepare('SELECT id FROM users WHERE username=?').get(req.params.username);
  if (!t || t.id === req.user.id) return res.status(400).json({ error: 'Invalid target' });
  const del = db.prepare('DELETE FROM follows WHERE follower_id=? AND following_id=?').run(req.user.id, t.id);
  if (!del.changes) db.prepare('INSERT INTO follows VALUES(?,?)').run(req.user.id, t.id);
  res.json({ following: !del.changes });
});

app.listen(3000, () => console.log('Running at http://localhost:3000'));