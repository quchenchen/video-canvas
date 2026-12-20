package sculta

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
)

type point [2]float64

// parseProfile 限定竖直截面的局部坐标，必须占满宽高范围，才能用声明尺寸确定真实边界。
func parseProfile(raw json.RawMessage) ([]point, error) {
	var rows []json.RawMessage
	if json.Unmarshal(raw, &rows) != nil || len(rows) < 3 || len(rows) > 24 {
		return nil, errors.New("profile 需要 3–24 个二维点")
	}
	points := make([]point, len(rows))
	low, high := point{1, 1}, point{}
	for i, row := range rows {
		if !vector(row, points[i][:], 0, 1) {
			return nil, errors.New("profile 每个点需要两个 0 至 1 的坐标")
		}
		for k, n := range points[i] {
			low[k], high[k] = min(low[k], n), max(high[k], n)
		}
	}
	if low != (point{}) || high != (point{1, 1}) {
		return nil, errors.New("profile 两轴的最小值和最大值必须分别为 0 和 1")
	}
	if err := validatePolygon(points); err != nil {
		return nil, err
	}
	return points, nil
}

// 单位平面中的容差用于拒绝退化边和接近零的面积，避免不同内核版本给出不同的三角剖分。
const profileEpsilon = 1e-9

func cross(a, b, c point) float64 {
	return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])
}

// 共用端点的边在顶点处检查。其他边不允许相交、相切或共线重叠。
func validatePolygon(points []point) error {
	n := len(points)
	area := 0.0
	for i, a := range points {
		b := points[(i+1)%n]
		if math.Abs(cross(a, b, points[(i+2)%n])) <= profileEpsilon {
			return errors.New("profile 的顶点不能重合或连续三点共线")
		}
		area += a[0]*b[1] - a[1]*b[0]
		for j := i + 2; j < n; j++ {
			if i == 0 && j == n-1 {
				continue
			}
			if intersect(a, b, points[j], points[(j+1)%n]) {
				return errors.New("profile 的边不能相交、重叠或相切")
			}
		}
	}
	if math.Abs(area) <= profileEpsilon {
		return errors.New("profile 面积过小")
	}
	if area < 0 {
		slices.Reverse(points)
	}
	return nil
}

func intersect(a, b, c, d point) bool {
	for k := range a {
		if max(a[k], b[k])+profileEpsilon < min(c[k], d[k]) || max(c[k], d[k])+profileEpsilon < min(a[k], b[k]) {
			return false
		}
	}
	return !sameSide(a, b, c, d) && !sameSide(c, d, a, b)
}

func sameSide(a, b, c, d point) bool {
	u, v := cross(a, b, c), cross(a, b, d)
	return min(u, v) > profileEpsilon || max(u, v) < -profileEpsilon
}
