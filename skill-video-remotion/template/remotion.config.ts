import {Config} from '@remotion/cli/config';

// Output standard. Both CLI renders and Studio's Render button use these.
Config.setVideoImageFormat('jpeg');
Config.setCodec('h264');
Config.setCrf(18);
Config.setPixelFormat('yuv420p');
Config.setColorSpace('bt709'); // otherwise JPEG frames produce yuvj420p (full range)
Config.setAudioCodec('aac');
Config.setAudioBitrate('192k');

// If Remotion's own browser fails to download, provide Chrome via env (machine-specific path stays out of the repo):
// export REMOTION_BROWSER_EXECUTABLE="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
Config.setBrowserExecutable(process.env.REMOTION_BROWSER_EXECUTABLE ?? null);
