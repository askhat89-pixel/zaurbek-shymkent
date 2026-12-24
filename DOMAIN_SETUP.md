# Доменді баптау нұсқаулығы (zaurbek.kz)

Қазір қосымшалар **тегін HTTPS** адресінде жұмыс істеп тұр:
- Сатып алушы: `https://askhat89-pixel.github.io/zaurbek-shymkent/`
- Сатушы PRO: `https://askhat89-pixel.github.io/zaurbek-shymkent/seller.html`
- QR тексеру: `https://askhat89-pixel.github.io/zaurbek-shymkent/verify.html`
- Құпиялылық саясаты: `https://askhat89-pixel.github.io/zaurbek-shymkent/privacy.html`

Өз доменіңізді (мысалы, **`zaurbek.kz`**) қосқыңыз келсе:

## 1. Домен сатып алу (Қазақстан)
- Тіркеушілер: **ps.kz**, **hoster.kz**, **nic.kz** (~3 500–6 500 ₸/жыл, ИИН/БИН қажет).
- Ұсынылатын атаулар: `zaurbek.kz`, `zaurbekstroy.kz`, `zaurbek-shym.kz`.

## 2. DNS жазбаларын қосу (тіркеуші кабинетінде)
| Түрі | Аты (Host) | Мәні (Value) | Не үшін |
|---|---|---|---|
| `A` | `@` | `185.199.108.153` | GitHub Pages |
| `A` | `@` | `185.199.109.153` | GitHub Pages |
| `A` | `@` | `185.199.110.153` | GitHub Pages |
| `A` | `@` | `185.199.111.153` | GitHub Pages |
| `CNAME` | `www` | `askhat89-pixel.github.io` | www нұсқасы |
| `CNAME` | `api` | `<render-URL>` | Backend API (`server/`) |

## 3. GitHub Pages-ке байлау
1. GitHub → `askhat89-pixel/zaurbek-shymkent` → **Settings → Pages → Custom domain** → `zaurbek.kz` жазып **Save** басыңыз.
2. SSL дайын болғанда **Enforce HTTPS** белгісін қосыңыз (тегін Let's Encrypt сертификаты).
3. Сатып алған соң маған домен атын жазсаңыз, мен:
   - `CNAME` файлын қосамын,
   - `verify.html` QR сілтемесін, Telegram Mini App батырмасын және `CORS_ORIGINS` параметрлерін жаңа доменге ауыстырамын!
