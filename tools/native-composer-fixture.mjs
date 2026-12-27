import assert from "node:assert/strict";

const viewer = "dom_user";
const flair = "11111111-1111-4111-8111-111111111111";
const sr = "native";
const fileControl = `<input type="file" multiple accept="image/*" onchange="
  for (const file of this.files) {
    const preview = document.createElement('div');
    preview.dataset.uploadState = 'pending';
    this.after(preview);
    setTimeout(() => preview.dataset.uploadState = top.failUpload ? 'failed' : 'complete', 80);
  }">`;
const editButton = `<button type="button" onclick="
  this.nextElementSibling.hidden = false;
  this.hidden = true;">Edit</button>
  <form hidden action="/api/editusertext">
    <textarea name="text">Original body</textarea>
    <button type="button" onclick="
      const body = this.form.elements.text.value;
      top.sent.push(body);
      this.form.parentNode.querySelector('[slot]').textContent = body;
      this.form.remove();">Save</button>
  </form>`;
const thread = `<shreddit-post id="t3_own" post-type="text" author="dom_user" post-title="Mine"
    subreddit-name="native" permalink="/r/native/comments/own/slug/">
    <div slot="text-body">Original body</div>${editButton}
  </shreddit-post>
  <shreddit-comment thingid="t1_mine" postid="t3_own" author="dom_user">
    <div slot="comment">Original body</div>${editButton}
  </shreddit-comment>
  <form class="usertext">
    <input name="thing_id" type="hidden" value="t3_own">
    <textarea name="text"></textarea>${fileControl}
    <button type="button" onclick="this.nextElementSibling.hidden=false">GIF</button>
    <div hidden role="dialog" aria-label="GIF">
      <button type="button" data-giphy-id="wrong" onclick="throw Error('wrong GIF')">Other</button>
      <button type="button" data-giphy-id="ABC123" onclick="
        this.parentElement.hidden=true;
        const preview=document.createElement('div');
        preview.dataset.mediaId='giphy|' + this.dataset.giphyId;
        this.form.append(preview)">Chosen</button>
    </div>
    <button type="button" onclick="
      top.sent.push(this.form.querySelector('[type=file]').files[0]?.type || this.form.querySelector('[data-media-id]').dataset.mediaId);
      const node = document.querySelector('shreddit-comment').cloneNode(true);
      node.setAttribute('thingid', 't1_withgif');
      node.firstElementChild.textContent = this.form.elements.text.value;
      const img = new Image();
      img.src = 'https://i.redd.it/new.gif';
      node.firstElementChild.append(img);
      document.body.append(node)">Comment</button>
  </form>`;
const inlinePost = `<form>
    <input name="title">
    <div id="editor" contenteditable="true" role="textbox"></div>
    <input type="file" accept="image/*" onchange="
      const image = new Image(20,20);
      image.src = 'https://i.redd.it/inline.png';
      image.dataset.uploadState = 'complete';
      getSelection().getRangeAt(0).insertNode(image)">
    <button type="button" onclick="
      top.sent.push([...editor.childNodes].map(n => n.nodeType === 3 ? n.textContent : n.localName));
      const post = document.createElement('shreddit-post');
      post.id = 't3_inline';
      post.setAttribute('post-type','text');
      post.setAttribute('post-title','Inline');
      post.setAttribute('author','dom_user');
      post.setAttribute('subreddit-name','inline');
      editor.slot = 'text-body';
      post.append(editor);
      document.body.append(post);
      history.replaceState(null, '', '/r/inline/comments/inline/slug/')">Post</button>
  </form>`;
const postForm = `<form>
    <input name="sr" value="native"><input name="title">
    <select name="flair_id"><option value="">None</option>
      <option value="${flair}" data-editable="true">Topic</option>
      <option disabled value="22222222-2222-4222-8222-222222222222">Mods only</option>
    </select>
    <input name="flair_text"><textarea name="text"></textarea>${fileControl}
    <button type="button" onclick="
      const files = [...this.form.querySelector('[type=file]').files];
      if (this.form.querySelector('[data-upload-state=pending]')) throw Error('upload still pending');
      top.sent.push([this.form.elements.flair_id.value, this.form.elements.flair_text.value, files.map(f => f.type)]);
      location.assign('/r/native/comments/' + (files.length === 2 ? 'gallery' : files.length ? 'photo' : 'flair') + '/slug/');">Post</button>
  </form>`;
const modMail = to => `<form action="/api/compose">
  <input name="to" value="${to}"><input name="subject"><textarea name="text"></textarea>
  <button type="button" onclick="
    top.sent.push(Object.fromEntries(new FormData(this.form)));
    this.nextElementSibling.textContent = 'Message sent.';">Send</button>
  <div role="status"></div></form>`;

export function nativeFixture(url) {
  const path = url.pathname;
  if (path === "/comments/own/" || path === "/comments/own/_/mine/") return thread;
  if (path === "/r/native/submit/") return postForm;
  if (path === "/r/inline/submit/") return inlinePost;
  if (path === "/svc/shreddit/comments/r/native/t3_own") return thread;
  if (path === "/message/compose/") return modMail(url.searchParams.get("to") === "/r/native" ? "/r/native" : "someone");
  if (path.startsWith("/r/native/comments/")) {
    const id = path.split("/")[4];
    const image = '<img width="10" height="10" src="https://i.redd.it/new.png">';
    return `<shreddit-post id="t3_${id}" author="dom_user" subreddit-name="native"
      post-title="Media" permalink="${path}" post-type="${id === "photo" ? "image" : "text"}">
      ${id === "gallery" ? '<gallery-carousel><li>' + image + '</li><li>' + image + '</li></gallery-carousel>' : ""}
      ${id === "flair" ? '<div slot="text-body">Body</div><shreddit-post-flair>Custom</shreddit-post-flair>' : ""}
    </shreddit-post>`;
  }
}

export async function testNativeComposers(page, bridge) {
  const action = (op, args) => bridge("action", { op, args: { viewer, ...args } });
  const sent = () => page.evaluate(() => window.sent);
  const postId = "t3_own";
  const edit = { postId, original: "Original body", text: "Updated", id: "t1_mine" };
  assert.match((await action("edit", { ...edit, original: "Stale" })).error, /draft/);
  assert.equal((await action("edit", edit)).value?.comment?.body, "Updated");
  const edited = await action("edit", { ...edit, id: postId });
  assert.equal(edited.value?.id, postId, JSON.stringify(edited));
  const mail = { to: "/r/native", subject: "Question", text: "Private message" };
  assert.match((await action("compose", { ...mail, to: "/r/wrong" })).error, /draft/);
  assert.ok((await action("compose", mail)).value);
  assert.deepEqual(await sent(), ["Updated", "Updated", mail]);
  const choices = (await bridge("post-flairs", {}, sr)).value;
  assert.deepEqual(choices.map(c => [c.id, c.text, c.editable]), [[flair, "Topic", true]]);
  const post = { sr, title: "Media" };
  const self = { ...post, kind: "self", text: "Body", flair_id: flair, flair_text: "Custom" };
  assert.match((await action("submit", { ...self, flair_id: "22222222-2222-4222-8222-222222222222" })).error, /draft/);
  const flaired = await action("submit", self);
  assert.equal(flaired.value?.id, "t3_flair", JSON.stringify(flaired));
  const upload = async (gif = false) => {
    const file = gif ? { type: "image/gif", data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" } :
      { type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBApI96+AAAAAASUVORK5CYII=" };
    const result = await bridge("upload", { file });
    assert.ok(result.value?.id, JSON.stringify(result));
    return result.value;
  };
  const photo = { ...post, kind: "image", url: (await upload()).url };
  await page.evaluate(() => { window.failUpload = true; });
  assert.match((await action("submit", photo)).error, /draft/);
  await page.evaluate(() => { window.failUpload = false; });
  const result = await action("submit", photo);
  assert.equal(result.value?.id, "t3_photo", JSON.stringify(result));
  const items = [await upload(true), await upload()];
  const gallery = await action("submit_gallery", { ...post, items });
  assert.equal(gallery.value?.id, "t3_gallery", JSON.stringify(gallery));
  const gif = await upload(true);
  const comment = await action("comment", { parent: postId, text: "Hello ![gif](" + gif.id + ")" });
  assert.equal(comment.value?.id, "t1_withgif", JSON.stringify(comment));
  const remote = await action("comment", { parent: postId, text: "Hello ![gif](giphy|ABC123)" });
  assert.equal(remote.value?.id, "t1_withgif", JSON.stringify(remote));
  const inline = await action("submit", { kind: "self", sr: "inline", title: "Inline",
    text: "Before ![img](" + (await upload()).id + ") After" });
  assert.equal(inline.value?.id, "t3_inline", JSON.stringify(inline));
  assert.deepEqual((await sent()).slice(3), [[flair, "Custom", []], ["", "", ["image/png"]],
    ["", "", ["image/gif", "image/png"]], "image/gif", "giphy|ABC123", ["Before", "img", "After"]]);
  assert.equal(await page.locator("html > iframe").count(), 0);
}
