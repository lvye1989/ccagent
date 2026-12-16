// 门当户对 · 只通过 CCAGENT 的原生账号、目录及图像回执访问官方模型。
import { createHash } from 'node:crypto';
import { getPlatformAccountClient, enterPlatformAccount } from '../src/platform/account.ts';
import { officialServicesView } from '../src/platform/gatewayClient.ts';
import {
  getDesignImageConfig,
  generateDesignImage,
  resumeDesignImage,
} from '../src/services/images/designImageProvider.ts';

let stage = 'account';
async function run() {
  let raw = '';
  for await (const part of process.stdin) raw += part;
  const input = JSON.parse(raw);
  const client = await getPlatformAccountClient();
  const live =
    typeof client.synchronizeVerifiedSession === 'function'
      ? await client.synchronizeVerifiedSession()
      : await client.requireSession();
  const { session } = await enterPlatformAccount();
  const access = await client.accountAccess();
  if (
    access.user.id !== live.user.id ||
    session.user.id !== live.user.id ||
    access.origin !== client.origin
  )
    throw Error();
  const sub = createHash('sha256')
    .update(JSON.stringify([client.origin, live.user.id]))
    .digest('hex');
  if (input.op === 'identity') return { sub, expires: Date.parse(live.expiresAt) };
  if (sub !== input.sub) throw Error();
  stage = 'catalog';
  const signal = AbortSignal.timeout(240000);
  const getResult = async () => {
    if (input.op === 'resume') {
      stage = 'image';
      return resumeDesignImage(input.id, signal);
    }
    const config = await getDesignImageConfig(process.cwd());
    if (!config.configured || config.provider !== 'official') throw Error();
    const view = await officialServicesView();
    const models = [];
    for (const route of config.routes || []) {
      if (!/^kie-gpt-image-2-5-(flare|sunburst)-t2i$/.test(route.id)) continue;
      const service = view.routes.find((r) => r.id === route.id);
      const price = service?.pricing;
      const rate = price?.definition?.rates?.find((r) => r.metric === 'output_images_1k');
      const estimate = Number(rate?.price) * Number(price?.markup);
      if (
        price?.currency !== 'CNY' ||
        Number(rate?.unitQuantity) !== 1 ||
        !(estimate > 0 && estimate <= 0.3) ||
        service?.limits?.fallbackEnabled !== false
      )
        continue;
      models.push({
        id: route.id,
        name: route.name,
        fen: Math.ceil(estimate * 100),
        quote: price.fingerprint,
      });
    }
    if (input.op === 'catalog') return { models };
    stage = 'quote';
    if (
      input.op !== 'create' ||
      !models.some((m) => m.id === input.model && m.quote === input.quote) ||
      !['1:1', '3:2', '3:4'].includes(input.ratio)
    )
      throw Error();
    stage = 'image';
    return generateDesignImage(
      {
        requestId: input.id,
        model: input.model,
        signal,
        kind: 'architecture',
        references: [],
        generationMode: 'text-to-image',
        aspect_ratio: input.ratio,
        resolution: '1K',
        background: 'auto',
        prompt: input.prompt,
      },
      process.cwd(),
    );
  };
  const result = await getResult();
  if ('models' in result) return result;
  if (result.provider !== 'official' || result.images.length !== 1) throw Error();
  const { width, height, dataURL } = result.images[0];
  return { width, height, dataURL };
}
const respond = (x: unknown) => process.stdout.write('@@BRIDGE ' + JSON.stringify(x) + '\n');
try {
  respond(await run());
} catch (e: any) {
  respond({
    failure: stage,
    code:
      e?.code === 'DESIGN_IMAGE_FAILED' && String(e?.message).includes('后台图像服务凭据无效')
        ? 'IMAGE_SUPPLIER_AUTH'
        : /^[A-Z0-9_]{2,64}$/.test(e?.code)
          ? e.code
          : undefined,
  });
}
