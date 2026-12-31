// afconvert 直接输出 16 位会截掉立体声混合后的峰值。保留浮点混音，先扫描一次，
// 再用同一个增益在临时文件内向前写 16 位声音，避免整段声音进入应用内存。
use std::{
    fs::File,
    io::{self, ErrorKind},
    os::unix::fs::FileExt,
    sync::atomic::{AtomicBool, Ordering},
};

fn sample(bytes: &[u8]) -> f32 {
    f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

pub(super) fn compact(file: &File, cancel: &AtomicBool) -> io::Result<()> {
    // 只处理本程序请求 afconvert 生成的单声道 16 kHz Float32 WAV。
    let mut header = [0_u8; 44];
    file.read_exact_at(&mut header, 0)?;
    let number = |b: &[u8]| u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as u64;
    let length = file.metadata()?.len();
    if &header[..4] != b"RIFF"
        || number(&header[4..]) + 8 != length
        || &header[8..16] != b"WAVEfmt "
        || number(&header[24..]) != 16000
        || number(&header[28..]) != 64000
        || number(&header[32..]) != 0x0020_0004
    {
        return Err(ErrorKind::InvalidData.into());
    }
    // 部分单声道录音带声道布局，系统会写 WAVE_FORMAT_EXTENSIBLE。
    let mut start = match (number(&header[16..]), number(&header[20..])) {
        (16, 0x0001_0003) => 44,
        (40, 0x0001_fffe) => {
            let mut subtype = [0; 16];
            file.read_exact_at(&mut subtype, 44)?;
            if number(&header[36..]) != 0x0020_0016
                || subtype != [3, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113]
            {
                return Err(ErrorKind::InvalidData.into());
            }
            file.read_exact_at(&mut header[36..], 60)?;
            68
        }
        _ => return Err(ErrorKind::InvalidData.into()),
    };
    if &header[36..40] == b"FLLR" {
        start += 8 + number(&header[40..]);
        file.read_exact_at(&mut header[36..], start - 8)?;
    }
    let bytes = number(&header[40..]);
    if &header[36..40] != b"data"
        || bytes == 0
        || !bytes.is_multiple_of(4)
        || start + bytes != length
    {
        return Err(ErrorKind::InvalidData.into());
    }

    let mut block = vec![0; 1024 * 1024];
    let mut peak = 0.0_f32;
    for pass in 0..2 {
        let gain = if peak > 1.0 {
            32766.0 / f64::from(peak)
        } else {
            32767.0
        };
        let mut offset = 0;
        while offset < bytes {
            if cancel.load(Ordering::Relaxed) {
                return Err(ErrorKind::Interrupted.into());
            }
            let n = block.len().min((bytes - offset) as usize);
            file.read_exact_at(&mut block[..n], start + offset)?;
            if pass == 0 {
                for &chunk in block[..n].as_chunks::<4>().0 {
                    let value = f32::from_le_bytes(chunk);
                    if !value.is_finite() {
                        return Err(ErrorKind::InvalidData.into());
                    }
                    peak = peak.max(value.abs());
                }
            } else {
                for i in 0..n / 4 {
                    let value = (f64::from(sample(&block[4 * i..])) * gain) as i16;
                    block[2 * i..2 * i + 2].copy_from_slice(&value.to_le_bytes());
                }
                file.write_all_at(&block[..n / 2], 44 + offset / 2)?;
            }
            offset += n as u64;
        }
    }
    // 移除 FLLR，前端与 Windows 共用分块 WAV 的长度与格式校验。
    let size = (bytes / 2) as u32;
    header[4..8].copy_from_slice(&(size + 36).to_le_bytes());
    header[16..20].copy_from_slice(&16u32.to_le_bytes());
    header[20..22].copy_from_slice(&1u16.to_le_bytes());
    header[28..32].copy_from_slice(&32000u32.to_le_bytes());
    header[32..34].copy_from_slice(&2u16.to_le_bytes());
    header[34..36].copy_from_slice(&16u16.to_le_bytes());
    header[40..44].copy_from_slice(&size.to_le_bytes());
    file.write_all_at(&header, 0)?;
    file.set_len(u64::from(size) + 44)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peak_in_later_block_controls_the_entire_recording() {
        let size = 1024 * 1024 + 4u32;
        let mut header = b"RIFF".to_vec();
        header.extend((size + 36).to_le_bytes());
        header.extend(b"WAVEfmt ");
        for value in [16u32, 0x0001_0003, 16000, 64000, 0x0020_0004] {
            header.extend(value.to_le_bytes());
        }
        header.extend(b"data");
        header.extend(size.to_le_bytes());
        let file = tempfile::tempfile().unwrap();
        file.write_all_at(&header, 0).unwrap();
        file.write_all_at(&1.0_f32.to_le_bytes(), 44).unwrap();
        let cancel = AtomicBool::new(false);
        assert_eq!(
            compact(&file, &cancel).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
        file.write_all_at(&(-1.5_f32).to_le_bytes(), 40 + u64::from(size))
            .unwrap();
        assert_eq!(
            compact(&file, &AtomicBool::new(true)).unwrap_err().kind(),
            ErrorKind::Interrupted
        );
        compact(&file, &cancel).unwrap();
        let mut sample = [0; 2];
        file.read_exact_at(&mut sample, 44).unwrap();
        assert_eq!(i16::from_le_bytes(sample), 21844);
        file.read_exact_at(&mut sample, 42 + u64::from(size) / 2)
            .unwrap();
        assert_eq!(i16::from_le_bytes(sample), -32766);
    }
}
