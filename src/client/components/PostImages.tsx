// The new-post composer's images: an image post's picture, or a gallery's.
// Each is uploaded by the page as soon as it is picked (or pasted), like a
// reply's, and shown from the picked file until the post is sent.

import { useEffect, useRef, useState } from "react";
import { IMAGE_TYPES } from "../../providers/upload";
import { site, uploadImage } from "../lib/api";
import { toast } from "../lib/platform";
import { Icon } from "./Icon";

export type PostImage = {
  key: number;
  /** The picked file, shown until the post is sent. */
  preview: string;
  /** The site's name for it (a Reddit media ID, a Lemmy image URL), once uploaded. */
  ref?: string;
  /** Where the site put it, for an image post, when it said. */
  url?: string;
  failed?: true;
};

let nextKey = 1;

/** The images picked for a post, each uploaded as it's added. */
export function usePostImages(max: number) {
  const [images, setImages] = useState<PostImage[]>([]);
  const previews = useRef<string[]>([]);
  useEffect(() => () => previews.current.forEach((url) => URL.revokeObjectURL(url)), []);

  const update = (key: number, change: Partial<PostImage>) =>
    setImages((current) =>
      current.map((image) => (image.key === key ? { ...image, ...change } : image)),
    );

  const add = (files: Iterable<File>) => {
    const picked = [...files];
    if (picked.some((file) => !IMAGE_TYPES.includes(file.type))) {
      toast("Attach a PNG, JPEG, GIF or WebP image.");
      return;
    }
    const room = Math.max(0, max - images.length);
    if (picked.length > room)
      toast(max === 1 ? "A post here takes one image." : `A post can have at most ${max} images.`);
    for (const file of picked.slice(0, room)) {
      const key = nextKey++;
      const preview = URL.createObjectURL(file);
      previews.current.push(preview);
      setImages((current) => [...current, { key, preview }]);
      uploadImage(file).then(
        ({ ref, url }) => update(key, url ? { ref, url } : { ref }),
        (error: unknown) => {
          update(key, { failed: true });
          toast(error instanceof Error ? error.message : `${site.name} could not take the image.`);
        },
      );
    }
  };

  const remove = (key: number) =>
    setImages((current) => current.filter((image) => image.key !== key));

  return {
    images,
    add,
    remove,
    uploading: images.some((image) => !image.ref && !image.failed),
    failed: images.some((image) => image.failed),
  };
}

/** The picked images, each removable, and a tile to add more. */
export const PostImageGrid = ({
  images,
  max,
  onAdd,
  onRemove,
}: {
  images: PostImage[];
  max: number;
  onAdd: (files: Iterable<File>) => void;
  onRemove: (key: number) => void;
}) => {
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="post-images" role="group" aria-label="Images">
      {images.map((image, index) => (
        <div className="post-image" key={image.key}>
          <img src={image.preview} alt={`Image ${index + 1}`} />
          {!image.ref && !image.failed ? (
            <span className="post-image-state">
              <span className="spinner" aria-label="Uploading" />
            </span>
          ) : image.failed ? (
            <span className="post-image-state is-failed">
              <Icon name="close" size={20} />
              Failed
            </span>
          ) : null}
          <button
            type="button"
            className="reply-saved-forget"
            aria-label={`Remove image ${index + 1}`}
            title="Remove"
            onClick={() => onRemove(image.key)}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
      {images.length < max ? (
        <button
          type="button"
          className="post-image-add"
          onClick={() => picker.current?.click()}
        >
          <Icon name="addCircle" size={28} />
          {images.length ? "Add more" : max > 1 ? "Add images" : "Add image"}
        </button>
      ) : null}
      <input
        ref={picker}
        type="file"
        accept={IMAGE_TYPES.join(",")}
        multiple={max > 1}
        hidden
        onChange={(event) => {
          onAdd(event.target.files ?? []);
          event.target.value = "";
        }}
      />
    </div>
  );
};
