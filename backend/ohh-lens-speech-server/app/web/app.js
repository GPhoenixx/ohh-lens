import { Transcript } from "./transcript.js";

const SAMPLE_RATE = 16000;
const LANGUAGES = [
  "zh", "en", "yue", "ar", "de", "fr", "es", "pt", "id", "it",
  "ko", "ru", "th", "vi", "ja", "tr", "hi", "ms", "nl", "sv",
  "da", "fi", "pl", "cs", "fil", "fa", "el", "hu", "mk", "ro",
];

const $ = (id) => document.getElementById(id);
const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

let transcript = new Transcript();
let session = null;
let pipWindow = null;

function setupLanguages() {
  const options = LANGUAGES
    .map((code) => ({ code, name: languageNames.of(code) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  $("source-language").append(new Option("Auto-detect", "auto"));
  $("target-language").append(new Option("No translation", "same"));
  for (const { code, name } of options) {
    $("source-language").append(new Option(name, code));
    $("target-language").append(new Option(name, code));
  }

  $("source-language").value = localStorage.getItem("source-language") ?? "en";
  $("target-language").value = localStorage.getItem("target-language") ?? "vi";
  for (const id of ["source-language", "target-language"]) {
    $(id).addEventListener("change", () => {
      localStorage.setItem(id, $(id).value);
      render();
    });
  }
}

async function refreshMicrophones() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const saved = localStorage.getItem("microphone") ?? "default";
  const microphones = devices.filter(
    ({ kind, deviceId }) => kind === "audioinput" && deviceId && deviceId !== "default",
  );
  $("microphone").replaceChildren(
    new Option("System default", "default"),
    ...microphones.map(({ label, deviceId }) => new Option(label, deviceId)),
  );
  $("microphone").value = saved;
  if ($("microphone").selectedIndex === -1) $("microphone").value = "default";
}

function translationHint() {
  const source = $("source-language").value;
  const target = $("target-language").value;
  if (source === "auto") return "Choose a spoken language to turn on translation.";
  if (target === "same" || source === target) return "Translation is off.";
  return "Translations appear here after each sentence.";
}

async function hasMicrophone(id) {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.some(({ kind, deviceId }) => kind === "audioinput" && deviceId === id);
}

function openMicrophone(deviceId) {
  // Voice-call processing would filter out speech coming from the computer's own speakers.
  return navigator.mediaDevices.getUserMedia({
    audio: { deviceId, echoCancellation: false, noiseSuppression: false, autoGainControl: true },
  });
}

async function captureStream(source) {
  if (source === "mic") {
    if (!(await hasMicrophone($("microphone").value))) {
      // Device IDs stay hidden until access is granted, and the prompt may open a different microphone.
      const stream = await openMicrophone({ ideal: $("microphone").value });
      await refreshMicrophones();
      if (!(await hasMicrophone($("microphone").value))) return stream;
      stream.getTracks().forEach((track) => track.stop());
    }
    return openMicrophone({ exact: $("microphone").value });
  }

  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 1 },
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    systemAudio: "include",
  });
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("No audio was shared. Pick a tab and turn on audio sharing in the dialog.");
  }
  return stream;
}

class Session {
  phase = "connecting";
  pendingChunks = [];

  async start({ source, language, targetLanguage }) {
    this.stream = await captureStream(source);
    for (const track of this.stream.getTracks()) {
      track.addEventListener("ended", () => this.stop());
    }

    this.audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
    await this.audioContext.audioWorklet.addModule("pcm-worklet.js");
    if (this.phase === "ended") return;
    if (this.phase === "stopping") {
      this.end();
      return;
    }

    const input = this.audioContext.createMediaStreamSource(
      new MediaStream(this.stream.getAudioTracks()),
    );
    const worklet = new AudioWorkletNode(this.audioContext, "pcm-worklet", { numberOfOutputs: 0 });
    worklet.port.onmessage = ({ data }) => this.sendAudio(data);
    input.connect(worklet);

    const url = new URL("ws/transcribe", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.socket = new WebSocket(url);
    this.socket.onopen = () => {
      this.socket.send(JSON.stringify({
        type: "start",
        session_id: crypto.randomUUID(),
        sample_rate: SAMPLE_RATE,
        channels: 1,
        sample_format: "pcm_s16le",
        language,
        target_language: targetLanguage,
      }));
    };
    this.socket.onmessage = ({ data }) => this.handleEvent(JSON.parse(data));
    this.socket.onclose = () => this.end("Lost the connection to the speech server.");
  }

  sendAudio(chunk) {
    const peak = new Int16Array(chunk).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    // Square root keeps quiet speech visible on the meter.
    $("level").value = Math.sqrt(peak / 32768);
    if (this.phase === "connecting") this.pendingChunks.push(chunk);
    if (this.phase === "streaming") this.socket.send(chunk);
  }

  handleEvent(event) {
    if (event.type === "ready") {
      this.pendingChunks.forEach((chunk) => this.socket.send(chunk));
      this.pendingChunks = [];
      this.ready = true;
      if (this.phase === "stopping") {
        this.sendStop();
      } else {
        this.phase = "streaming";
      }
    } else if (event.type === "error") {
      this.end(event.message);
    } else if (event.type === "closed") {
      this.end();
    } else {
      transcript.apply(event);
    }
    render();
  }

  stop() {
    if (this.phase === "stopping" || this.phase === "ended") return;
    this.phase = "stopping";
    this.releaseAudio();
    if (this.ready) this.sendStop();
    render();
  }

  sendStop() {
    this.socket.send(JSON.stringify({ type: "stop" }));
  }

  releaseAudio() {
    this.stream?.getTracks().forEach((track) => track.stop());
    if (this.audioContext && this.audioContext.state !== "closed") this.audioContext.close();
  }

  end(error) {
    if (this.phase === "ended") return;
    this.phase = "ended";
    this.releaseAudio();
    this.socket?.close();
    session = null;
    showError(error);
    render();
  }
}

function showError(message) {
  $("error").textContent = message ?? "";
  $("error").hidden = !message;
}

function describeError(error) {
  if (error.name === "NotAllowedError") {
    return "Audio access was not allowed. Allow it in the browser, then start again.";
  }
  if (error.name === "NotFoundError") return "No microphone was found.";
  return error.message;
}

async function toggleListening() {
  if (session) {
    session.stop();
    return;
  }

  const current = new Session();
  session = current;
  transcript = new Transcript();
  showError();
  render();
  try {
    await current.start({
      source: document.querySelector("input[name=source]:checked").value,
      language: $("source-language").value,
      targetLanguage: $("target-language").value,
    });
  } catch (error) {
    current.end(current.phase === "stopping" ? undefined : describeError(error));
  }
}

function paragraph(text, className) {
  const element = document.createElement("p");
  element.textContent = text;
  element.className = className;
  return element;
}

function fillPinnedToBottom(container, children) {
  const pinned = container.scrollHeight - container.scrollTop - container.clientHeight < 20;
  container.replaceChildren(...children);
  if (pinned) container.scrollTop = container.scrollHeight;
}

function render() {
  const phase = session?.phase ?? "idle";
  const labels = {
    idle: ["Start listening", "Idle"],
    connecting: ["Stop", "Connecting"],
    streaming: ["Stop", "Listening"],
    stopping: ["Finishing…", "Finishing"],
  };
  [$("toggle").textContent, $("status").textContent] = labels[phase];
  $("toggle").disabled = phase === "stopping";
  $("status").dataset.phase = phase;
  $("settings").disabled = phase !== "idle";
  $("level").hidden = phase !== "streaming";
  $("microphone-field").hidden = document.querySelector("input[name=source]:checked").value !== "mic";

  const pairs = [...transcript.pairs.values()];
  $("idle").hidden = phase !== "idle" || !transcript.isEmpty;
  $("columns").hidden = !$("idle").hidden;

  const lines = transcript.finals.map((line) => paragraph(line, "final"));
  if (transcript.partial) lines.push(paragraph(transcript.partial, "partial"));
  if (lines.length === 0) {
    const hint = phase === "connecting" ? "Allow audio access if the browser asks…" : "Waiting for speech…";
    lines.push(paragraph(hint, "hint"));
  }
  fillPinnedToBottom($("transcript"), lines);

  const translations = pairs.map(({ source, translated }) => {
    const element = document.createElement("div");
    element.append(paragraph(source, "source"), paragraph(translated, "translated"));
    return element;
  });
  if (translations.length === 0) translations.push(paragraph(translationHint(), "hint"));
  fillPinnedToBottom($("translations"), translations);

  if (pipWindow) renderPip(pairs.at(-1));
}

function renderPip(latestPair) {
  const captions = transcript.captionLines;
  const children = latestPair
    ? [paragraph(captions.at(-1) ?? latestPair.source, "source"), paragraph(latestPair.translated, "translated")]
    : captions.map((line) => paragraph(line, "translated"));
  if (children.length === 0) children.push(paragraph("Waiting for speech…", "hint"));
  pipWindow.document.body.replaceChildren(...children);
}

async function togglePip() {
  if (pipWindow) {
    pipWindow.close();
    return;
  }
  pipWindow = await documentPictureInPicture.requestWindow({ width: 640, height: 160 });
  const stylesheet = pipWindow.document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = new URL("style.css", location.href);
  pipWindow.document.head.append(stylesheet);
  pipWindow.document.body.className = "pip";
  pipWindow.addEventListener("pagehide", () => {
    pipWindow = null;
  });
  render();
}

setupLanguages();
refreshMicrophones();
navigator.mediaDevices.addEventListener("devicechange", refreshMicrophones);
$("microphone").addEventListener("change", () => {
  localStorage.setItem("microphone", $("microphone").value);
});
document.querySelectorAll("input[name=source]").forEach((input) => {
  input.addEventListener("change", render);
});
$("toggle").addEventListener("click", toggleListening);
$("pip").addEventListener("click", togglePip);
$("pip").hidden = !("documentPictureInPicture" in window);
render();
