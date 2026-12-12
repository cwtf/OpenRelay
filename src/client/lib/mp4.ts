/** Combines separate Reddit tracks into a standard MP4 without re-encoding. */
export const muxAudioVideo = async (
  videoData: Uint8Array,
  audioData: Uint8Array,
): Promise<Uint8Array> => {
  const {
    BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacketSink,
    EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output,
  } = await import('mediabunny');
  const videoInput = new Input({ source: new BufferSource(videoData), formats: [MP4] });
  const audioInput = new Input({ source: new BufferSource(audioData), formats: [MP4] });
  try {
    const [video, audio] = await Promise.all([
      videoInput.getPrimaryVideoTrack(),
      audioInput.getPrimaryAudioTrack(),
    ]);
    if (!video || !audio) throw new Error('Missing video or audio track');
    const [videoCodec, audioCodec, videoConfig, audioConfig] = await Promise.all([
      video.getCodec(), audio.getCodec(), video.getDecoderConfig(), audio.getDecoderConfig(),
    ]);
    if (!videoCodec || !audioCodec || !videoConfig || !audioConfig) {
      throw new Error('Unsupported video or audio track');
    }

    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const videoSource = new EncodedVideoPacketSource(videoCodec);
    const audioSource = new EncodedAudioPacketSource(audioCodec);
    output.addVideoTrack(videoSource, { rotation: await video.getRotation() });
    output.addAudioTrack(audioSource);

    try {
      await output.start();
      const copyVideo = async () => {
        let first = true;
        for await (const packet of new EncodedPacketSink(video).packets()) {
          await videoSource.add(packet, first ? { decoderConfig: videoConfig } : undefined);
          first = false;
        }
        if (first) throw new Error('Empty video track');
        videoSource.close();
      };
      const copyAudio = async () => {
        let first = true;
        for await (const packet of new EncodedPacketSink(audio).packets()) {
          await audioSource.add(packet, first ? { decoderConfig: audioConfig } : undefined);
          first = false;
        }
        if (first) throw new Error('Empty audio track');
        audioSource.close();
      };
      await Promise.all([copyVideo(), copyAudio()]);
      await output.finalize();
      if (!target.buffer) throw new Error('Missing MP4 output');
      return new Uint8Array(target.buffer);
    } catch (error) {
      await output.cancel();
      throw error;
    }
  } finally {
    videoInput.dispose();
    audioInput.dispose();
  }
};
