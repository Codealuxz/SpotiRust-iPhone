import Foundation
import AudioToolbox

// Les flux SB'Music sont du WebM/Opus, qu'AVFoundation ne lit pas. On recopie les paquets Opus tels quels
// dans un fichier CAF : iOS décode alors l'Opus lui-même, sans réencodage ni PCM sur le disque.
enum WebmOpusError: Error, LocalizedError {
    case notWebm, noOpusTrack, noPackets, audioFile(OSStatus)

    var errorDescription: String? {
        switch self {
        case .notWebm: return "flux non WebM"
        case .noOpusTrack: return "aucune piste Opus"
        case .noPackets: return "aucun paquet audio"
        case .audioFile(let status): return "écriture CAF impossible (\(status))"
        }
    }
}

struct WebmOpus {
    private static let segment: UInt32 = 0x18538067
    private static let cluster: UInt32 = 0x1F43B675
    private static let tracks: UInt32 = 0x1654AE6B
    private static let trackEntry: UInt32 = 0xAE
    private static let blockGroup: UInt32 = 0xA0
    private static let codecId: UInt32 = 0x86
    private static let codecPrivate: UInt32 = 0x63A2
    private static let trackNumber: UInt32 = 0xD7
    private static let simpleBlock: UInt32 = 0xA3
    private static let block: UInt32 = 0xA1
    private static let ebmlHeader: UInt32 = 0x1A45DFA3
    private static let containers: Set<UInt32> = [segment, cluster, tracks, trackEntry, blockGroup]

    private let bytes: [UInt8]
    private var opusTrack: UInt64?
    private var currentTrack: (number: UInt64?, codec: String?, head: [UInt8]?) = (nil, nil, nil)
    private(set) var head: [UInt8] = []
    private(set) var packets: [ArraySlice<UInt8>] = []

    init(data: Data) {
        bytes = [UInt8](data)
    }

    static func isWebm(_ data: Data) -> Bool {
        data.count > 4 && data.prefix(4).elementsEqual([0x1A, 0x45, 0xDF, 0xA3])
    }

    private func vint(at offset: Int, keepMarker: Bool) -> (value: UInt64, length: Int, unknown: Bool)? {
        guard offset < bytes.count else { return nil }
        let first = bytes[offset]
        var length = 1
        var mask: UInt8 = 0x80
        while length <= 8 && first & mask == 0 { mask >>= 1; length += 1 }
        guard length <= 8, offset + length <= bytes.count else { return nil }
        var value = UInt64(keepMarker ? first : first & (mask &- 1))
        for index in 1..<length { value = (value << 8) | UInt64(bytes[offset + index]) }
        let allOnes = (UInt64(1) << UInt64(7 * length)) - 1
        return (value, length, !keepMarker && value == allOnes)
    }

    private func uint(_ range: Range<Int>) -> UInt64 {
        range.reduce(UInt64(0)) { ($0 << 8) | UInt64(bytes[$1]) }
    }

    mutating func parse() throws {
        guard bytes.count > 4, uint(0..<4) == UInt64(Self.ebmlHeader) else { throw WebmOpusError.notWebm }
        walk(0, bytes.count)
        guard !head.isEmpty else { throw WebmOpusError.noOpusTrack }
        guard !packets.isEmpty else { throw WebmOpusError.noPackets }
    }

    private mutating func walk(_ start: Int, _ end: Int) {
        var offset = start
        while offset < end {
            guard let id = vint(at: offset, keepMarker: true), let size = vint(at: offset + id.length, keepMarker: false) else { return }
            let element = UInt32(truncatingIfNeeded: id.value)
            let body = offset + id.length + size.length
            let bodyEnd = size.unknown ? end : min(end, body + Int(clamping: size.value))
            if Self.containers.contains(element) {
                if element == Self.trackEntry { currentTrack = (nil, nil, nil) }
                walk(body, bodyEnd)
                if element == Self.trackEntry, currentTrack.codec == "A_OPUS", let head = currentTrack.head {
                    opusTrack = currentTrack.number
                    self.head = head
                }
            } else {
                switch element {
                case Self.codecId: currentTrack.codec = String(bytes: bytes[body..<bodyEnd], encoding: .ascii)
                case Self.codecPrivate: currentTrack.head = Array(bytes[body..<bodyEnd])
                case Self.trackNumber: currentTrack.number = uint(body..<bodyEnd)
                case Self.simpleBlock, Self.block: readBlock(body, bodyEnd)
                default: break
                }
            }
            offset = bodyEnd
        }
    }

    // YouTube n'utilise pas le « lacing » : un bloc = un paquet Opus.
    private mutating func readBlock(_ start: Int, _ end: Int) {
        guard let track = vint(at: start, keepMarker: false) else { return }
        let header = start + track.length + 3
        guard header < end, opusTrack == nil || opusTrack == track.value else { return }
        let lacing = (bytes[start + track.length + 2] >> 1) & 0x03
        guard lacing == 0 else { return }
        packets.append(bytes[header..<end])
    }

    // RFC 6716 §3.1 : durée d'un paquet Opus à 48 kHz d'après son octet TOC.
    static func samples(in packet: ArraySlice<UInt8>) -> UInt32 {
        guard let toc = packet.first else { return 0 }
        let config = Int(toc >> 3)
        let frameSize: UInt32
        switch config {
        case 0...11: frameSize = [480, 960, 1920, 2880][config % 4]
        case 12...15: frameSize = [480, 960][config % 2]
        default: frameSize = [120, 240, 480, 960][config % 4]
        }
        let frames: UInt32
        switch toc & 0x03 {
        case 0: frames = 1
        case 1, 2: frames = 2
        default: frames = packet.count > 1 ? UInt32(packet[packet.startIndex + 1] & 0x3F) : 0
        }
        return frameSize * frames
    }

    var channels: UInt32 { head.count > 9 ? UInt32(head[9]) : 2 }
    var preSkip: UInt32 { head.count > 11 ? UInt32(head[10]) | UInt32(head[11]) << 8 : 0 }

    // Écrit un CAF Opus lisible par AVAudioFile, avec le pré-saut de l'en-tête Opus comme « priming ».
    func writeCaf(to url: URL) throws {
        var format = AudioStreamBasicDescription(
            mSampleRate: 48000, mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
            mFramesPerPacket: 0, mBytesPerFrame: 0, mChannelsPerFrame: channels, mBitsPerChannel: 0, mReserved: 0)
        var file: AudioFileID?
        var status = AudioFileCreateWithURL(url as CFURL, kAudioFileCAFType, &format, .eraseFile, &file)
        guard status == noErr, let file else { throw WebmOpusError.audioFile(status) }
        defer { AudioFileClose(file) }

        var payload = [UInt8]()
        var descriptions = [AudioStreamPacketDescription]()
        payload.reserveCapacity(packets.reduce(0) { $0 + $1.count })
        descriptions.reserveCapacity(packets.count)
        var totalFrames: Int64 = 0
        for packet in packets {
            let frames = Self.samples(in: packet)
            descriptions.append(AudioStreamPacketDescription(mStartOffset: Int64(payload.count), mVariableFramesInPacket: frames, mDataByteSize: UInt32(packet.count)))
            payload.append(contentsOf: packet)
            totalFrames += Int64(frames)
        }
        var count = UInt32(descriptions.count)
        status = payload.withUnsafeBytes { raw in
            AudioFileWritePackets(file, false, UInt32(payload.count), &descriptions, 0, &count, raw.baseAddress!)
        }
        guard status == noErr else { throw WebmOpusError.audioFile(status) }
        var table = AudioFilePacketTableInfo(mNumberValidFrames: totalFrames - Int64(preSkip), mPrimingFrames: Int32(preSkip), mRemainderFrames: 0)
        AudioFileSetProperty(file, kAudioFilePropertyPacketTableInfo, UInt32(MemoryLayout<AudioFilePacketTableInfo>.size), &table)
    }

    static func convert(_ data: Data, to url: URL) throws {
        var demuxer = WebmOpus(data: data)
        try demuxer.parse()
        try demuxer.writeCaf(to: url)
    }
}
