# Açık TV — Ücretsiz Online M3U Yönetim Paneli

## 1. Yerel Çalıştırma (Anında Test)
```powershell
cd C:\Users\PC\.gemini\antigravity\scratch\acik-tv-panel
npm start
```
- **Admin Paneli:** `http://localhost:4000/admin` (Varsayılan şifre: `aciktv123`)
- **Uygulama API:** `http://localhost:4000/api/config`

## 2. Tamamen Ücretsiz İnternete Yayınlama (Render.com Free — 0 TL)
1. Bu klasörü GitHub'da ücretsiz bir depoya (repo) yükleyin.
2. [render.com](https://render.com) üzerinde ücretsiz hesap açın → **New + → Blueprint** (veya **Web Service**) seçip GitHub deponuzu bağlayın.
3. Ortam değişkenlerinden (`Environment Variables`) `ADMIN_PASSWORD` şifresini kendi güçlü şifrenizle değiştirin.
4. Render size ücretsiz bir HTTPS adresi verir (örn. `https://acik-tv-panel.onrender.com`).
5. `Açık TV` uygulamasında **Kaynaklar → Online Panel Sunucusu** alanına bu adresi yazın — artık panelden eklediğiniz tüm M3U listeleri dünyanın her yerindeki cihazlarda otomatik güncellenir!
