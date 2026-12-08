import AVFoundation
import AudioToolbox
import SpotiRustDSP

private func fourCC(_ code: String) -> FourCharCode {
    code.utf8.reduce(0) { ($0 << 8) | FourCharCode($1) }
}

// Les effets de SpotiRust bureau (dsp.rs compilé pour iOS) glissés dans AVAudioEngine comme une unité d'effet,
// entre la lecture du fichier et la vitesse.
final class EffectsAudioUnit: AUAudioUnit {
    static let componentDescription = AudioComponentDescription(
        componentType: kAudioUnitType_Effect,
        componentSubType: fourCC("srfx"),
        componentManufacturer: fourCC("Cdlx"),
        componentFlags: 0,
        componentFlagsMask: 0
    )

    private static let registration: Void = {
        AUAudioUnit.registerSubclass(EffectsAudioUnit.self, as: componentDescription, name: "SpotiRust: Effets", version: 1)
    }()

    static func makeNode() -> AVAudioUnitEffect {
        _ = registration
        return AVAudioUnitEffect(audioComponentDescription: componentDescription)
    }

    // Lu par le fil audio : une classe pour que le bloc de rendu voie les tampons recréés à chaque allocation.
    private final class RenderState {
        var dsp: OpaquePointer?
        var scratch: AVAudioPCMBuffer?
    }

    private static let maxFrames: AUAudioFrameCount = 4096
    private let state = RenderState()
    private let inputBus: AUAudioUnitBus
    private let outputBus: AUAudioUnitBus
    private var inputs: AUAudioUnitBusArray!
    private var outputs: AUAudioUnitBusArray!
    private var params: SrParams?

    override init(componentDescription: AudioComponentDescription, options: AudioComponentInstantiationOptions = []) throws {
        let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 2)!
        inputBus = try AUAudioUnitBus(format: format)
        outputBus = try AUAudioUnitBus(format: format)
        try super.init(componentDescription: componentDescription, options: options)
        inputs = AUAudioUnitBusArray(audioUnit: self, busType: .input, busses: [inputBus])
        outputs = AUAudioUnitBusArray(audioUnit: self, busType: .output, busses: [outputBus])
        maximumFramesToRender = Self.maxFrames
    }

    override var inputBusses: AUAudioUnitBusArray { inputs }
    override var outputBusses: AUAudioUnitBusArray { outputs }
    override var canProcessInPlace: Bool { true }

    override func allocateRenderResources() throws {
        try super.allocateRenderResources()
        guard inputBus.format.channelCount == outputBus.format.channelCount else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(kAudioUnitErr_FormatNotSupported))
        }
        state.scratch = AVAudioPCMBuffer(pcmFormat: outputBus.format, frameCapacity: maximumFramesToRender)
        state.dsp = sr_dsp_new(Float(outputBus.format.sampleRate))
        if var params { sr_dsp_set(state.dsp, &params) }
    }

    override func deallocateRenderResources() {
        let dsp = state.dsp
        state.dsp = nil
        state.scratch = nil
        sr_dsp_free(dsp)
        super.deallocateRenderResources()
    }

    func apply(_ next: SrParams) {
        params = next
        guard let dsp = state.dsp else { return }
        var copy = next
        sr_dsp_set(dsp, &copy)
    }

    override var internalRenderBlock: AUInternalRenderBlock {
        let state = self.state
        return { _, timestamp, frameCount, _, outputData, _, pullInputBlock in
            guard let pull = pullInputBlock else { return kAudioUnitErr_NoConnection }
            let output = UnsafeMutableAudioBufferListPointer(outputData)
            if output.first?.mData == nil, let scratch = state.scratch {
                let own = UnsafeMutableAudioBufferListPointer(scratch.mutableAudioBufferList)
                for index in 0..<min(output.count, own.count) {
                    output[index].mData = own[index].mData
                    output[index].mDataByteSize = frameCount * UInt32(MemoryLayout<Float>.size)
                }
            }
            var flags = AudioUnitRenderActionFlags()
            let status = pull(&flags, timestamp, frameCount, 0, outputData)
            guard status == noErr else { return status }
            guard let dsp = state.dsp, let left = output.first?.mData?.assumingMemoryBound(to: Float.self) else { return noErr }
            let right = output.count > 1 ? output[1].mData?.assumingMemoryBound(to: Float.self) : nil
            sr_dsp_process(dsp, left, right, frameCount)
            return noErr
        }
    }
}

extension SrParams {
    // Clés de engineParams() côté JS (src/lib/fx.js).
    init(_ object: [String: Any]) {
        self.init()
        func value(_ key: String, _ fallback: Float) -> Float {
            (object[key] as? NSNumber).map { $0.floatValue } ?? fallback
        }
        bass_db = value("bass", 0)
        reverb = value("reverb", 0)
        reverb_size = value("reverbSize", 2.5)
        echo = value("echo", 0)
        echo_time = value("echoTime", 0.3)
        pan8d = value("pan8d", 0)
        pan8d_period = value("pan8dPeriod", 9)
        lowpass = value("lowpass", 0)
        punch = value("punch", 0)
        karaoke = value("karaoke", 0)
        lofi = value("lofi", 0)
        width = value("width", 0)
        vinyl = value("vinyl", 0)
        vinyl_speed = value("speed", 1)
        normalize = value("normalize", 0)
        mono = value("mono", 0)
        balance = value("balance", 0)
        let bands = (object["bands"] as? [[String: Any]] ?? []).prefix(Int(SR_MAX_BANDS))
        band_count = UInt32(bands.count)
        withUnsafeMutableBytes(of: &band_frequency) { raw in
            let slots = raw.bindMemory(to: Float.self)
            for index in slots.indices { slots[index] = 1_000 }
            for (index, band) in bands.enumerated() { slots[index] = (band["frequency"] as? NSNumber)?.floatValue ?? 1_000 }
        }
        withUnsafeMutableBytes(of: &band_gain_db) { raw in
            let slots = raw.bindMemory(to: Float.self)
            for index in slots.indices { slots[index] = 0 }
            for (index, band) in bands.enumerated() { slots[index] = (band["gain"] as? NSNumber)?.floatValue ?? 0 }
        }
    }
}
