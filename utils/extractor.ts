// WhatsApp Web session extraction.
//
// Adapted from whatsapp-session-extractor (MIT, marcoscarraro):
// https://github.com/marcoscarraro/whatsapp-session-extractor
//
// `extractWhatsAppSession` is injected into the page's MAIN world via
// chrome.scripting.executeScript. It MUST be fully self-contained: no imports,
// no references to outer scope, no chrome.* APIs. It returns the extracted
// session with all binary fields as base64 strings, in the shape the Baileys
// API expects (see ExtractedSession in the baileys-api). Optional fields are
// omitted (never null) so the downstream schema validation accepts them.
//
// SECURITY: the returned session is full impersonation credentials. Never log
// it. This function deliberately avoids console output of any key material.

export interface ExtractedSession {
  noiseCandidates: { private: string; public: string }[];
  identityKey: { private: string; public: string };
  registrationId: number;
  advSecretKey: string;
  account: {
    details: string;
    accountSignatureKey: string;
    accountSignature: string;
    deviceSignature: string;
  };
  id: string;
  lid?: string;
  platform?: string;
  signedPreKey?: {
    keyId: number;
    private: string;
    public: string;
    signature: string;
  };
  pushName?: string;
  routingInfo?: string;
}

export interface ExtractionMeta {
  waWebVersion: string | null;
  phoneNumber: string | null;
}

export type ExtractionResult =
  | { success: true; session: ExtractedSession; meta: ExtractionMeta }
  | { success: false; error: string };

// Injected into web.whatsapp.com (MAIN world). Returns ExtractionResult.
export function extractWhatsAppSession(): Promise<unknown> {
  return (async () => {
    const b64 = (bytes: ArrayBuffer | ArrayBufferView): string => {
      const arr =
        bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let s = "";
      for (const x of arr) s += String.fromCharCode(x);
      return btoa(s);
    };
    const fromB64 = (v: string) =>
      Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
    const ls = (k: string) => localStorage.getItem(k);
    const lsj = (k: string) => {
      const v = ls(k);
      if (v == null) return null;
      try {
        return JSON.parse(v);
      } catch {
        return v;
      }
    };

    const getRecord = (dbName: string, storeName: string, key: unknown) =>
      new Promise<any>((res, rej) => {
        const r = indexedDB.open(dbName);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const db = r.result;
          try {
            const tx = db.transaction(storeName, "readonly");
            const g = tx.objectStore(storeName).get(key as IDBValidKey);
            g.onsuccess = () => {
              db.close();
              res(g.result);
            };
            g.onerror = () => {
              db.close();
              rej(g.error);
            };
          } catch (e) {
            // A missing object store (e.g. after logout) throws synchronously
            // here; without this catch the promise never settles and extraction
            // hangs forever on "Extracting the session…".
            db.close();
            rej(e);
          }
        };
      });

    const getAllRecords = (dbName: string, storeName: string) =>
      new Promise<any[]>((res, rej) => {
        const r = indexedDB.open(dbName);
        r.onerror = () => rej(r.error);
        r.onsuccess = () => {
          const db = r.result;
          try {
            const tx = db.transaction(storeName, "readonly");
            const g = tx.objectStore(storeName).getAll();
            g.onsuccess = () => {
              db.close();
              res(g.result || []);
            };
            g.onerror = () => {
              db.close();
              rej(g.error);
            };
          } catch (e) {
            db.close();
            rej(e);
          }
        };
      });

    // AES-CTR (zero counter) — how WhatsApp Web stores private fields alongside
    // an encKey (static identity, etc.).
    const decCtr = (encKey: CryptoKey, valueBuf: BufferSource) =>
      crypto.subtle.decrypt(
        { name: "AES-CTR", counter: new Uint8Array(16), length: 64 },
        encKey,
        valueBuf,
      );

    const maybeField = async (f: any): Promise<string> => {
      if (f && f.encKey && f.value) return b64(await decCtr(f.encKey, f.value));
      return b64(f);
    };

    const detectWaVersion = (): string | null => {
      const semver = /\d+\.\d+\.\d+(?:\.\d+)?/;
      try {
        const v = (window as any).Debug && (window as any).Debug.VERSION;
        if (v && semver.test(String(v)))
          return String(v).match(semver)![0];
      } catch {
        /* ignore */
      }
      try {
        const meta = document.querySelector('meta[name="version"]');
        const content = meta?.getAttribute("content");
        if (content && semver.test(content)) return content.match(semver)![0];
      } catch {
        /* ignore */
      }
      return null;
    };

    try {
      // ---- Noise keypair candidates (only one private->public pair is valid;
      // the Baileys API cycles them until the handshake succeeds) ----
      const dbKey = (await getRecord("wawc_db_enc", "keys", 1)).key as CryptoKey;
      const salt = fromB64(lsj("WAWebEncKeySalt"));
      const ivs = ((lsj("WANoiseInfoIv") || []) as string[]).map(fromB64);
      const noise = lsj("WANoiseInfo");
      const noisePriv = fromB64(noise.privKey);
      const noisePub = fromB64(noise.pubKey);
      const noiseCandidates: { private: string; public: string }[] = [];
      for (let i = 0; i < ivs.length; i++) {
        for (let j = 0; j < ivs.length; j++) {
          try {
            const key = await crypto.subtle.deriveKey(
              {
                name: "HKDF",
                hash: "SHA-256",
                salt,
                info: new Uint8Array([0]),
              },
              dbKey,
              { name: "AES-CBC", length: 128 },
              false,
              ["decrypt"],
            );
            const pv = await crypto.subtle.decrypt(
              { name: "AES-CBC", iv: ivs[i] },
              key,
              noisePriv,
            );
            const pb = await crypto.subtle.decrypt(
              { name: "AES-CBC", iv: ivs[j] },
              key,
              noisePub,
            );
            if (pv.byteLength === 32 && pb.byteLength === 32)
              noiseCandidates.push({ private: b64(pv), public: b64(pb) });
          } catch {
            /* invalid IV combination */
          }
        }
      }
      if (noiseCandidates.length === 0)
        throw new Error("Could not derive any Noise key candidate");

      // ---- Static Signal identity (AES-CTR with the record's own encKey) ----
      const decStatic = async (name: string) => {
        const rec = await getRecord("signal-storage", "signal-meta-store", name);
        const pt = await decCtr(rec.value.encKey, rec.value.value);
        if (pt.byteLength !== 32)
          throw new Error(`${name} unexpected length ${pt.byteLength}`);
        return b64(pt);
      };
      const identityKey = {
        private: await decStatic("signal_static_privkey"),
        public: await decStatic("signal_static_pubkey"),
      };

      // ---- ADV signed identity + registration id ----
      const adv = (
        await getRecord("signal-storage", "signal-meta-store", "adv_signed_identity")
      ).value;
      const account = {
        details: b64(adv.details),
        accountSignatureKey: b64(adv.accountSignatureKey),
        accountSignature: b64(adv.accountSignature),
        deviceSignature: b64(adv.deviceSignature),
      };
      const registrationId = Number(
        (await getRecord("signal-storage", "signal-meta-store", "signal_reg_id"))
          .value,
      );

      const advSecretKey: string | null = noise.recoveryToken ?? null;
      if (!advSecretKey)
        throw new Error("advSecretKey (recoveryToken) not found in WANoiseInfo");

      // ---- JIDs (companion device) ----
      const norm = (v: unknown) =>
        v == null ? null : String(v).replace("@c.us", "@s.whatsapp.net");
      const id = norm(lsj("last-wid-md"));
      const lid = norm(lsj("WALid"));
      if (!id) throw new Error("Companion JID (last-wid-md) not found");

      // ---- Signed pre-key (may be encrypted or raw) ----
      let signedPreKey:
        | { keyId: number; private: string; public: string; signature: string }
        | undefined;
      try {
        const recs = await getAllRecords("signal-storage", "signed-prekey-store");
        const rec = recs.length
          ? recs.reduce((a, b) => (Number(b.keyId) > Number(a.keyId) ? b : a))
          : null;
        if (rec && rec.keyPair) {
          signedPreKey = {
            keyId: Number(rec.keyId),
            private: await maybeField(rec.keyPair.privKey),
            public: await maybeField(rec.keyPair.pubKey),
            signature: await maybeField(rec.signature),
          };
        }
      } catch {
        /* signed-prekey-store missing — Baileys default is used */
      }

      // ---- Push name (best-effort) ----
      let pushName: string | undefined;
      try {
        const own = await getRecord("model-storage", "contact", id);
        pushName = (own && (own.pushname || own.name)) || undefined;
      } catch {
        /* no own contact */
      }

      // ---- Routing info (localStorage, uncertain key, best-effort) ----
      let routingInfo: string | undefined;
      try {
        const isB64 = (s: string) => /^[A-Za-z0-9+/]{2,}={0,2}$/.test(s);
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && /rout/i.test(k)) {
            const raw = (ls(k) || "").trim();
            if (raw && isB64(raw)) {
              routingInfo = raw;
              break;
            }
          }
        }
      } catch {
        /* ignore */
      }

      const session: ExtractedSession = {
        noiseCandidates,
        identityKey,
        registrationId,
        advSecretKey,
        account,
        id,
        platform: "android",
      };
      if (lid) session.lid = lid;
      if (signedPreKey) session.signedPreKey = signedPreKey;
      if (pushName) session.pushName = pushName;
      if (routingInfo) session.routingInfo = routingInfo;

      const phoneNumber = id ? `+${id.split(/[:@]/)[0]}` : null;

      return {
        success: true,
        session,
        meta: { waWebVersion: detectWaVersion(), phoneNumber },
      } satisfies ExtractionResult;
    } catch (error) {
      return {
        success: false,
        error:
          error && (error as Error).message
            ? (error as Error).message
            : String(error),
      } satisfies ExtractionResult;
    }
  })();
}
