import art from '../assets/about-art.json'
import { inkOutline } from './aboutWriting'

// 书写模拟使用放大 40 倍的坐标。
export const MARK_SCALE = 40
export const handPath = inkOutline(art.mPairs, MARK_SCALE)
export const fullHand = handPath(art.mPairs.length - 1)
