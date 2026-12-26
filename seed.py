"""seed2.py <engine or Studio API address> [cookie]: mock videos and pictures of mixed heights, and 5 talking photos. All at $0."""
import json, sys, urllib.request
api, cookie = sys.argv[1], (sys.argv[2:] or [""])[0]
def call(route, body, method="POST"):
    head = {"content-type": "application/json", **({"cookie": f"vinci_studio_session={cookie}", "origin": api.removesuffix("/vinci-api")} if cookie else {})}
    return json.load(urllib.request.urlopen(urllib.request.Request(api + route, json.dumps(body).encode(), head, method=method), timeout=60))
call("/init", {"demo": True})
words = ["a red boat", "a kite over the sea", "a lighthouse at dusk", "rain on a window", "a green hill", "an old key", "a paper crane"]
ratios = ["16:9", "9:16", "1:1", "16:9", "9:16", "16:9", "21:9"]
base = {"preference": "cheapest", "project_id": "default"}
stills = []
for text, ratio in zip(words, ratios):
    size = "1280x720"
    for skill, model, more in (("video-generate", "mock:mp4:v1", {"duration": 3, "resolution": size}), ("image-generate", "mock:png:v1", {"resolution": "1x1"})):
        done = call("/runs", {**base, "skill": f"@tryvinci/{skill}", "model_id": model, "inputs": {"prompt": text, "aspect_ratio": ratio, **more}})
        assert done["state"] == "completed", done.get("error")
        if skill == "image-generate": stills.append(done["outputs"][0])
for still, text in list(zip(stills, words))[:5]:
    done = call("/runs", {**base, "skill": "@tryvinci/talking-photo", "model_id": "mock:mp4:v1", "inputs": {"image": still, "prompt": text}})
    print(done["state"], end=" ")
print("| 7 videos, 7 pictures, 5 talking photos")

# 24 more videos, as large as real ones: the store does not check, so each demo file becomes one of the 12 real videos of the sample show.
import pathlib, shutil
URLS = ["https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/3f854920df0cc13af5a8a845461eab816123f0e75074f712a1401f0ae64dad98.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/dfd3d394693c23047d0559c5955c40abc96085c5319bea5e3297d9932e5a44dc.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/a546e43095ef5b9d8fedad27dccd13a5f451788bb50f43f56b25ad785a6e3a13.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/f28328bdd2ea452b074e82a0c07b32a2f6ed5891f2e08dd0bf7141785fb5ff3d.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/0c20b139714a9c37ef95b9a72d58351f102746cc08138b8cfdf208ee2d553218.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/9c6ab1584dc82c5610e9eefc5c6f1cf2b829964afafcfccdd54c19cff197e9ad.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/d040627ebd28b135b6645a4b3277d38799bcae9804ff78313f0bd74503f18fad.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/3277c043743ba060fb640cdef57e062cb2f6370799c7850ee41ea05d7c4d71e0.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/ec03726f7b9a7c645eef0aecdbfa19446da6ee48d406a3d3036957fb6f0c48eb.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/e50bc3b2e2a0598d9827a4591817cfece1488629a2e46a29ec6c75bb36e6b319.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/de1edc0c70a5111d4be5642b92eafdcd0143b3cb47a2122d6c7ce8854530818b.mp4", "https://storage.googleapis.com/vinci-dev-engram-backend-workloads/samples/lamp-oil/3a10f28c82bac5a12d148134954e4f0dce91b8707e685cb5eaacf3f82c68aaaf.mp4"]
real = []
for n, url in enumerate(URLS):
    file = pathlib.Path(f"real{n}.mp4"); file.write_bytes(urllib.request.urlopen(url, timeout=60).read()); real.append(file)
for n in range(24):
    done = call("/runs", {**base, "skill": "@tryvinci/video-generate", "model_id": "mock:mp4:v1", "inputs": {"prompt": f"scene {n + 1} of the film", "aspect_ratio": "16:9", "duration": 5, "resolution": "1280x720"}})
    [stored] = pathlib.Path("home/cas").rglob(done["outputs"][0]); stored.chmod(0o644); shutil.copyfile(real[n % 12], stored)
print("24 real videos,", sum(f.stat().st_size for f in real) * 2 // 1_000_000, "MB")
# A shot with two keyframes and two videos, as the person makes them: new words between the two.
show, shot = call("/olf/sample", {})["path"], "e02/s03/sh014"
def take(kind, name):
    call("/olf/render", {"path": show, "shot": shot, "kind": kind})
    call("/olf/take", {"path": show, "take": f"{shot}/{name}", "status": "approved"}, "PATCH")
    call("/olf/select", {"path": show, "shot": shot, "choices": {kind: name}}, "PATCH")
take("keyframe", "kf1"); take("video", "v1")
call("/olf/shot", {"path": show, "shot": shot, "fields": {"description": "Mira looks up from the key toward the open door."}}, "PATCH")
take("keyframe", "kf2"); take("video", "v2")
mark = 0x811C9DC5
for letter in show: mark = ((mark ^ ord(letter)) * 0x01000193) & 0xFFFFFFFF
open("slug.txt", "w").write(f"tidewatch-{mark:08x}")
print("a shot with two videos in", show)
