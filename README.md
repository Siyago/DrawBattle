# يفنان!!!

لعبة رسم جماعية أونلاين: يدخل 3–4 لاعبين غرفة واحدة، يشاهد الجميع الصورة المرجعية نفسها، ويرسم كل لاعب على لوحته المستقلة خلال وقت موحّد، ثم تُحفظ الرسومات وتُقيّم.

## البنية
- `public/`: واجهة عربية RTL تعمل على الجوال والكمبيوتر.
- `worker/`: Cloudflare Worker + Durable Objects لإدارة الغرف، عضوية اللاعبين، بدء الجولة، والمؤقت عبر WebSocket.
- `scorer/`: خدمة تحكيم مستقلة تستخدم DINOv2 لاستخراج التشابه الدلالي، مع قياسات الحواف والأشكال والتكوين والألوان، وتدعم تدريب طبقة ترتيب من تفضيلات بشرية.

## تقليل استهلاك الخطة المجانية
- لا تُرسل حركات القلم إلى الخادم؛ كل لوحة رسم محلية ومستقلة، وهذا يقلل رسائل WebSocket ويحافظ على خصوصية الرسومات أثناء الجولة.
- Durable Objects تُستخدم فقط لتزامن حالة الغرفة واللاعبين وبداية/نهاية الجولة.
- الغرف المؤقتة لها صلاحية وتنظف تلقائيًا.
- الصور المرجعية الحالية ملفات SVG ثابتة ضمن ملفات الواجهة، فلا تحتاج R2 أو طلبات تخزين إضافية. لا توجد حاليًا روابط D1 أو R2 في إعدادات المشروع؛ لن نضيفهما إلا عندما نحتاج حفظًا دائمًا للرسومات أو النتائج، وبعد تحديد حدود الاستخدام.
- خدمة التحكيم منفصلة عن Cloudflare ويجب حساب استضافتها واستهلاكها بشكل مستقل.

## تشغيل خدمة التحكيم
تُشغّل خدمة Python بشكل مستقل عن Cloudflare. ثبّت PyTorch بإصدار CPU لتجنب تنزيل حزم CUDA، ثم ثبّت المتطلبات:

```bash
pip install --index-url https://download.pytorch.org/whl/cpu "torch>=2.4,<3.0"
pip install -r scorer/requirements.txt
export APP_ENV=production
export SCORER_API_KEY="ضع-مفتاحًا-سريًا-قويًا-هنا"
uvicorn scorer.app:app --host 0.0.0.0 --port 8000 --workers 1
```

أو ابنِ صورة Docker عبر `docker build -t yafnan-judge -f scorer/Dockerfile .` ثم شغّلها مع مجلد دائم للبيانات: `docker run --rm -p 8000:8000 -v "$PWD/judge-data:/data" -e SCORER_API_KEY="مفتاح-سري" yafnan-judge`. أول تشغيل ينزّل أوزان DINOv2-small (حوالي 88 MB) ويخزنها في كاش Hugging Face. استخدم `/health` للتحقق من الخدمة، و`/rank` لإرسال رسومات الجولة دفعة واحدة (من 2 إلى 4 رسومات) مقابل SVG مرجعي يرسله Worker من ملفات الموقع، وليس من متصفح اللاعب. أرسل المفتاح في ترويسة `X-API-Key`. يكتب المحرك خصائص كل رسمة ومقارنات اللاعبين إلى `TRAINING_DATA_DIR` (افتراضيًا `scorer/dataset/collected`) بملفي `drawings.csv` و`preferences.csv`. في Docker اربط مجلدًا دائمًا على `/data` حتى لا تضيع التقييمات عند إعادة إنشاء الحاوية. اضبط عنوان الخدمة في Worker كمتغير `SCORER_URL`، ثم أضف المفتاح بأمر `npx wrangler secret put SCORER_API_KEY`؛ لا تضع المفتاح في الواجهة أو المستودع. Worker يرسل الرسومات إلى `/rank` عند اكتمال الجولة، ويحوّل اختيارات اللاعبين إلى `/feedback` عبر الخادم.

## التشغيل المحلي للواجهة وWorker
يتطلب Node.js وWrangler:

```bash
npm install
npx wrangler dev
```

## النشر
```bash
npx wrangler deploy
```

## الحالة الحالية
تم تجهيز أساس إنشاء الغرف والانضمام، والتحقق من هوية اللاعب، وتحديد المضيف، ومنع بدء الجولة قبل وجود 3 لاعبين، ومزامنة المؤقت وحالة انتهاء الجولة. تمت إضافة مجموعة أولية من الصور المرجعية الثابتة. لم يتم بعد حفظ الرسومات في R2 أو تخزين النتائج في D1، محرك التحكيم يستخدم DINOv2-small المدرب مسبقًا مع قياسات الحواف والأشكال والتكوين والألوان، ويوفر `/rank` لترتيب رسومات الجولة. طبقة ترتيب خاصة قابلة للتدريب عبر `scorer/train_ranker.py`، لكنها لا تُعد معايرة حتى نجمع 25 مرجعًا مختلفًا على الأقل و200 مقارنة بشرية (160 تدريب و40 اختبارًا على الأقل) ونراجع دقة الاختبار. لا توجد بيانات بشرية تدريبية في المستودع حاليًا، لذلك لا ندّعي وجود موديل ترتيب خاص مدرّب. تم ربط نهاية الجولة بإرسال رسومات اللاعبين إلى خدمة التحكيم المستقلة، وعرض الترتيب والصور بعد انتهاء التقييم، وإتاحة مقارنات بشرية تحفظ في مجموعة CSV للتدريب. لا تُرسل ضربات القلم أثناء الرسم؛ تُرسل صورة PNG واحدة عند إنهاء اللاعب أو انتهاء المؤقت، وتُحفظ مؤقتًا في Durable Object ثم تُحذف عند انتهاء صلاحية الغرفة. يلزم نشر خدمة Python فعلية وضبط `SCORER_URL` و`SCORER_API_KEY` في Worker قبل عمل التحكيم الحي. لم يتم إجراء اختبار end-to-end على خدمة مستضافة بعد. ملاحظة المعايرة: أضفنا 26 صورة مرجعية مختلفة لتجاوز حد 25 مرجعًا المطلوب لمدرب الترتيب و200 مقارنة بشرية (160 تدريبًا و40 اختبارًا)، لذلك أصبح جمع 200 مقارنة بشرية (160 تدريبًا و40 اختبارًا) ممكنًا دون تكرار مرجع واحد على أنه صور مختلفة. سيظل النموذج غير معاير حتى تتوفر البيانات وتنجح دقة الاختبار في تجاوز 65%.


## Deploy the scorer on Render

The repository includes a Render Blueprint at `render.yaml`. It deploys the scorer from `scorer/Dockerfile` in Singapore, creates a persistent 1 GB disk at `/data`, stores the Hugging Face model cache and human-training CSV files on that disk, and generates `SCORER_API_KEY` as a secret.

1. In Render, choose **New → Blueprint** and connect `Siyago/DrawBattle`.
2. Select branch `feature/round-judging` and the repository's `render.yaml`.
3. Review the service before applying it. The configured Standard web-service plan has 1 CPU and 2 GB RAM (currently about **$25/month**); the 1 GB persistent disk adds about **$0.25/month**. Render's free 512 MB service is not suitable for this PyTorch model and cannot attach a persistent disk.
4. After the first deploy succeeds, copy the service's public URL (without a trailing slash) and set `SCORER_URL` on the Cloudflare Worker. Copy the generated `SCORER_API_KEY` into the Worker secret named `SCORER_API_KEY`.
5. Verify `https://YOUR-SERVICE.onrender.com/health` returns a healthy response, then run an end-to-end round.

The Render service is intentionally not created automatically by a GitHub commit: creating it requires your Render account and explicit approval of the paid plan. Do not merge the PR to `main` until the scorer is deployed and the Worker secrets are configured.
