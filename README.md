# miusic

วิดเจ็ต Spotify Now Playing สำหรับ OBS โฮสต์บน Vercel รองรับหลายบัญชี
Repository: https://github.com/modemnaphat/miusic

HTML/CSS/JavaScript + Vercel Node.js Function ใช้ built-in APIs ไม่มีแพ็กเกจที่ต้องติดตั้ง
ไม่ต้องเปิดเซิร์ฟเวอร์บนเครื่องตอนสตรีม

## สถานะ
โค้ดพร้อมสำหรับตั้งค่าและทดสอบบน Vercel ยังไม่ได้เชื่อมบัญชีจริงหรือ deploy
ทดสอบ backend ด้วยข้อมูลจำลอง ใช้ Node 22 ขึ้นไป (Vercel ตั้งเป็น Node 24)
ต้องตรวจ OAuth และ Browser Source จริงหลังตั้งค่า

## ขั้นตอนนำขึ้นเว็บ (ทำทีละขั้น)
1. นำไฟล์ในโฟลเดอร์นี้ขึ้น repository GitHub เดิม เก็บ README เดิมไว้หากมีข้อมูลสำคัญ
2. ใน Vercel เลือก Add New Project แล้ว Import modemnaphat/miusic
3. Framework Preset: Other, Root Directory: โฟลเดอร์หลัก
   vercel.json กำหนด Build Command เป็น node scripts/build.js และ Output Directory เป็น dist ไว้แล้ว
4. Deploy ครั้งแรกเพื่อรับ production URL หน้าเว็บจะแสดงว่าขาดค่าตั้งค่าใดบ้าง
5. สร้าง Supabase project แล้วเปิด SQL Editor วางเนื้อหาใน `supabase/schema.sql` และกด Run
   จากนั้นคัดลอก Project URL และ Secret API key จาก Project Settings > API Keys
6. ตั้ง Environment Variables เฉพาะ Production ตามตาราง แล้ว Redeploy
7. ใน Spotify app ตั้ง Redirect URI ให้ตรงกับ APP_URL ตามด้วย /api/callback ทุกตัวอักษร
   ตัวอย่าง https://miusic-example.vercel.app/api/callback
   แทนที่ URI ชั่วคราวเดิม ไม่ต้องเปิด localhost
8. เปิด production URL กดเข้าสู่ระบบด้วยบัญชี Spotify ของคุณ จากนั้นคัดลอก URL
9. OBS > Sources > + > Browser: วาง URL, Width 640, Height 180
   เปิด Shutdown source when not visible เพื่อลดคำขอเมื่อ source ไม่แสดง

## Environment Variables
ห้ามใส่ค่าจริงใน GitHub หรือส่ง Client Secret/token ในแชต

| ชื่อ | ค่า |
| --- | --- |
| APP_URL | Production origin เช่น https://miusic-example.vercel.app ไม่มี path |
| SPOTIFY_CLIENT_ID | Client ID จาก Spotify app |
| APP_SECRET | สุ่ม 32 bytes เป็น hex 64 ตัว ใช้เข้ารหัส token และ cookie |
| SUPABASE_URL | Project URL เช่น https://xxxx.supabase.co |
| SUPABASE_SECRET_KEY | Secret API key (`sb_secret_...`) ใช้ฝั่ง server เท่านั้น |

โค้ดเรียก Supabase RPC เพื่อรวมคำสั่งอ่าน record และขอล็อกไว้ใน request เดียว
ห้ามนำ `SUPABASE_SECRET_KEY` ไปไว้ในไฟล์ public หรือส่งให้ OBS
ใช้ PKCE จึงไม่ต้องใช้ Spotify Client Secret
สร้าง APP_SECRET บนเครื่องด้วย Node ที่มีอยู่ได้ (เมื่อถึงขั้นตั้งค่า):
`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`
อย่าเปลี่ยน APP_SECRET ระหว่างใช้งาน หากเปลี่ยนต้องล้างข้อมูล miusic ของแอปนี้ใน Supabase และเชื่อม Spotify ใหม่
อย่าใช้ฐานข้อมูลและ APP_URL ของ production สำหรับ preview deployment

## วิธีทำงาน
- หน้า / เป็นหน้าตั้งค่าของเจ้าของบัญชี มีตัวอย่างที่ระบุ DEMO ชัดเจน
- /widget.html เป็นพื้นหลังโปร่งใส ไม่เล่นเสียง คงเพลงล่าสุดระหว่างข้อมูลว่างหรือเครือข่ายสะดุด โดยเปลี่ยนเป็น placeholder เมื่อไม่มีข้อมูลเพลงที่ใช้ได้เกิน 15 วินาที (หรือซ่อนถ้าเปิดตัวเลือกซ่อน)
- OBS อ่านข้อมูลปกติประมาณทุก 2 วินาที (บวกเวลาตอบกลับของเครือข่าย/Spotify) ไม่ใช่ realtime
- แต่ละคำตอบระบุเวลาที่เหลือก่อนแคชหมดอายุ เพื่อให้พรีวิวกับ OBS ไม่ต้องรอเพิ่มอีกเต็มรอบ
- คำตอบไม่มีเพลงแคชเพียง 1 วินาที; ถ้า account lock ติดอยู่จะลองใหม่ตาม Retry-After
- การอ่านถี่ขึ้นเพิ่มจำนวนคำขอและการใช้โควตาประมาณ 2.5 เท่าเมื่อเทียบกับรอบ 5 วินาที (7.5 เท่าเทียบกับรอบเริ่มต้น 15 วินาที)
- ปิดหน้าพรีวิวเมื่อไม่ใช้ และเปิด Shutdown source when not visible ใน OBS เพื่อลดโควตา
- เวลาเพลงขยับฝั่งเบราว์เซอร์ทุก 500 ms แคชฝั่ง server ลดคำขอซ้ำ
- token อยู่ใน Supabase แบบ AES-256-GCM ไม่ส่ง Spotify token ให้ browser
- สิทธิ์อ่านวิดเจ็ตอยู่ในส่วน # ของ URL แล้วส่งเป็น Authorization header ไม่อยู่ใน query log
- ผู้ถือ URL ยังอ่านเพลงได้ จึงควรเก็บเป็นส่วนตัว สร้างลิงก์ใหม่เพื่อยกเลิกลิงก์เก่าได้
- ออกจากหน้าตั้งค่าไม่หยุด OBS; ตัดการเชื่อมต่อลบ token ที่แอปเก็บและยกเลิกลิงก์
- หากต้องการถอนสิทธิ์แอปที่ Spotify ด้วย ให้ลบแอปจากหน้า Apps ของบัญชี Spotify
- รองรับ refresh token ที่หมุนเปลี่ยนค่า, 204/no playback, 401, 403, 429 และ Retry-After
- OAuth ใช้บัญชีที่ Spotify /me ยืนยัน และป้องกัน state replay
- แต่ละบัญชีมีข้อมูล token, widget URL, cache, lock และธีมของตัวเอง
- API จัดการบัญชีใช้ ID จาก cookie ที่เข้ารหัสเท่านั้น ไม่รับ userId จาก client
- Widget URL เป็นสิทธิ์อ่านเพลงของบัญชีนั้น ใช้จัดการบัญชีไม่ได้
- เปลี่ยนธีมหรือซ่อนตอนหยุดเพลงแล้วบันทึกลงบัญชีอัตโนมัติ
  รูปแบบใน OBS ผูกกับ URL ที่คัดลอก ถ้าเปลี่ยนรูปแบบให้นำ URL ใหม่ไปวาง
- ล็อกเอาต์จากหน้าตั้งค่าไม่ยกเลิกลิงก์ OBS ของบัญชีใด

## ตรวจโค้ดโดยไม่ติดตั้งอะไร
รันด้วย Node ที่ติดตั้งอยู่แล้ว:
```
node --test
node --check lib/app.js
node --check public/dashboard.js
node --check public/widget.js
node scripts/build.js
```
การ build สร้าง dist/ สำหรับ deploy เท่านั้น ไม่รันเซิร์ฟเวอร์

## การเปลี่ยนจากเวอร์ชันบัญชีเดียว
ไม่ต้องตั้ง SPOTIFY_OWNER_ID อีกต่อไป ลบตัวแปรนี้จาก Vercel ได้
โครงสร้างนี้ใช้ storage namespace v2 และ session cookie ใหม่
หากเคยเชื่อมเวอร์ชันเก่า ให้เข้าสู่ระบบใหม่และเปลี่ยนลิงก์ OBS
ข้อมูลบัญชีเดียวเดิมจะไม่ถูกนำไปผูกกับผู้ใช้คนแรกโดยอัตโนมัติ
ข้อมูลเดิมใน Upstash จะไม่ถูกย้ายอัตโนมัติ และโควตาที่เต็มทำให้อ่านข้อมูลเดิมไม่ได้
หลังตั้ง Supabase และ deploy ให้เชื่อม Spotify ใหม่ แล้วคัดลอก OBS URL ใหม่; ลิงก์เดิมจะใช้ไม่ได้

## เริ่มใช้คนเดียวก่อน
คุณเข้าสู่ระบบและใช้วิดเจ็ตได้เหมือนเดิมโดยไม่ต้องตั้ง allowlist ในโค้ด
การรองรับหลายบัญชีไม่ได้ยกเลิกข้อจำกัด Spotify Development Mode
เมื่อจะให้คนอื่นทดสอบ ต้องให้แอป Spotify อนุญาตบัญชีเหล่านั้นตามโหมดและข้อกำหนดของ Spotify
หากจะเปิดสาธารณะ ต้องตรวจสิทธิ์แอปและโควตาให้รองรับก่อน

## ตรวจหลัง deploy
- เข้าเว็บและล็อกอินบัญชี Spotify แล้วเปิดเพลงใน Spotify
- ดูเพลงจริงในพรีวิวและ OBS ตรวจปก ชื่อ ศิลปิน และเวลา
- pause/resume, seek, เปลี่ยนเพลง และชื่อเพลงยาว/ภาษาไทย
- โหมดซ่อนตอนหยุดเพลง กับโหมดแสดง placeholder: Not playing / Play something on Spotify
- สร้างลิงก์ใหม่: ลิงก์เก่าต้องหยุดทำงาน
- ล็อกอินสองบัญชีในคนละ browser profile: แต่ละคนต้องได้ลิงก์/เพลง/ธีมของตนเอง
- เปลี่ยนลิงก์หรือตัดการเชื่อมต่อบัญชีหนึ่ง: อีกบัญชีต้องยังทำงาน
- ออกจากหน้าตั้งค่า: OBS ต้องยังอ่านเพลงได้
- ตัดการเชื่อมต่อ: OBS ต้องซ่อนวิดเจ็ต
- เปิด production widget URL ใน browser ที่ไม่ได้ล็อกอิน Vercel เพื่อยืนยันว่า OBS เข้าถึงได้
  หากมี Deployment Protection ต้องตั้ง production ให้ OBS เข้าถึงได้

## เงื่อนไขบริการและแหล่งอ้างอิง
- Spotify Development Mode ต้องให้เจ้าของแอปมี Premium:
  https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide
- Spotify refresh token มีอายุจำกัด ต้องเชื่อมใหม่เมื่อหมดอายุ:
  https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens
- Vercel Hobby ใช้ได้สำหรับ personal/non-commercial ตามเงื่อนไข:
  https://vercel.com/docs/limits/fair-use-guidelines
- Supabase Free ระบุ API requests แบบไม่จำกัด แต่ยังมีเพดานขนาดฐานข้อมูลและ egress ตามแผน
- Vercel Node runtime: https://vercel.com/docs/functions/runtimes/node-js
- Supabase pricing: https://supabase.com/pricing

## Placeholder เมื่อไม่ได้เล่นเพลง
- ปิดตัวเลือก “ซ่อนวิดเจ็ตเมื่อหยุดเพลง” เพื่อแสดงปกแผ่นเสียง placeholder พร้อม Not playing / Play something on Spotify และเวลา 0:00
- เมื่อ Spotify แจ้ง pause จะคงปก ชื่อเพลงและศิลปินเดิม พร้อมสถานะ Paused และหยุดเวลา; เมื่อเล่นต่อเวลาเดินตามปกติ
- เมื่อไม่มีเพลงตั้งแต่เปิดวิดเจ็ตจะแสดง placeholder ทันที
- ระหว่างเปลี่ยนเพลง หากข้อมูลหายชั่วคราว จะคงภาพเพลงล่าสุดไว้ไม่เกิน 15 วินาทีก่อนเปลี่ยนเป็น placeholder
- หากเปิดตัวเลือกซ่อน วิดเจ็ตยังซ่อนตามเดิม; ลิงก์ที่ถูกยกเลิกจะซ่อนทันที

## บันทึกการแก้อาการเปลี่ยนเพลงแล้ว OBS ตามช้า
ยืนยันจากการจำลองกับ source จริง ไม่ใช่การวัดเวลาบน OBS ของผู้ใช้:
- เดิม client รอ 15 วินาทีหลังคำขอ และ server แคช 14 วินาที การเปิดพรีวิวกับ OBS ต่างจังหวะจึงซ้อนความหน่วงได้
- Debugger ยืนยันเส้นทาง 503: client ซ่อนทันทีและใช้ขั้นต่ำ 15 วินาที แม้ Retry-After เป็น 3
- คำตอบว่าง 204 ถูกแคชนานเท่าเพลงปกติและ client ซ่อนทันที
- การจำลองเครือข่ายตอบทันทีทำให้อาการยังเกิด จึงไม่จำเป็นต้องมี OBS throttling หรือปัญหาเครือข่ายเพื่อกระตุ้นอาการนี้
- ชุดทดสอบใหม่ก่อนแก้: widget ผ่าน 3/9; backend timing ไม่ผ่าน 3/3
- หลังแก้: ทั้งหมดผ่าน 32/32 รวม pause, 401, 429, network error, stale expiry, cache age และการแยกบัญชี
- ช่องว่างเดิม: ทดสอบ API รายคำขอ แต่ไม่มีการทดสอบวงจร polling/visibility และการดึงข้อมูลเหลื่อมจังหวะของสอง client
- ยังต้องทดสอบใน OBS จริงหลัง deploy: เปลี่ยนเพลงขณะเปิดพรีวิว, ปิดพรีวิวแล้วลองอีกครั้ง, pause/resume
- ลิงก์ OBS เดิมใช้ต่อได้ หลัง deploy ให้ Refresh cache of current page ใน Browser Source เพื่อโหลด JavaScript ใหม่


## การกลับจาก Spotify และข้อความบน iOS
- API ส่ง Content-Type: application/json; charset=utf-8
- เมื่อ OAuth state/cookie หาย หมดอายุ หรือถูกใช้แล้ว จะกลับหน้าแรกพร้อมคำแนะนำเริ่มใหม่ แทนการแสดง JSON
- ยังคงตรวจ state และ cookie ตามเดิม ไม่ข้ามการยืนยันเพื่อให้ล็อกอินผ่าน
- ข้อผิดพลาดจากผู้ให้บริการไม่ส่ง code/token/state ลง URL หน้าข้อความ
- การจำลองก่อนแก้: missing-cookie recovery และ explicit charset ไม่ผ่าน 2 ข้อ; หลังแก้ชุดทดสอบทั้งหมดผ่าน 41 ข้อ
- การตรวจ production root ด้วย desktop/iPhone User-Agent ได้ 200 text/html ทั้งคู่ จึงยังไม่ยืนยันต้นเหตุกรณีผู้ใช้รายงานว่าเปิดหน้าแรกบน iOS แล้วเห็น JSON
- หากพบซ้ำ ให้เริ่มจาก Safari แท็บใหม่ที่ https://miusic.vercel.app/ โดยพิมพ์ URL เอง; ตรวจเฉพาะ pathname ของหน้าที่ผิดพลาดโดยไม่เผย OAuth query หรือ widget fragment

## รอบดึงข้อมูล 2 วินาที
ปรับทั้ง polling และแคชเพลงเป็น 2 วินาที ใช้แคชร่วมระหว่าง OBS/พรีวิวของบัญชีเดียวกัน และไม่เริ่มคำขอใหม่ก่อนรอบเดิมจบ
ยังเคารพ Retry-After และ backoff เมื่อบริการมีปัญหา เวลาแสดงจริงรวมความหน่วงของเครือข่ายและ Spotify ไม่ได้รับประกันว่าจะไม่เกิน 2 วินาที
ติดตาม usage ของ Vercel/Supabase/Spotify เมื่อใช้งานจริง

## TODO
- [ ] พิจารณาการเปิดให้บุคคลทั่วไปใช้งาน: ตรวจสิทธิ์ Spotify Extended Quota และทางเลือกสำหรับการใช้งานส่วนตัวแยกโปรเจกต์ (พักไว้ตามคำขอ ยังไม่ดำเนินการ)
## YouTube and YouTube Music widget

YouTube and YouTube Music use a Chrome/Edge extension because Google does not provide a public API for reading playback from an existing player tab. The extension reads the player page, sends only title, channel/artist, cover URL, playback state, and progress to miusic, and never reads Google cookies or audio.

1. Sign in to the miusic dashboard with Spotify, then choose **Create extension key** in the YouTube Music panel.
2. Download the repository ZIP and extract it. In Chrome or Edge, open Extensions, enable Developer mode, choose **Load unpacked**, and select `extension/youtube-music`.
3. Open the extension Options and paste the key from the dashboard. Rotating the key revokes the previous extension key.
4. Keep the extension enabled, open `music.youtube.com` or `youtube.com`, and play a track or video. In the dashboard, choose **YouTube / YouTube Music** as the source and copy its OBS URL.

The extension sends updates when the track or play state changes, with a 10-second heartbeat while a track is active. The widget polls the latest snapshot every 2 seconds and replaces it with the placeholder if updates stop for 20 seconds. Disconnecting YouTube revokes both the extension and widget keys.
