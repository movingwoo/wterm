// 키보드나 확대가 레이아웃 뷰포트와 별개로 보이는 영역만 바꾸는 상황을 재현한다.
// 높이를 생략하면 브라우저가 계산한 원래 값으로 돌아간다.
module.exports = function viewport(page, height = null, offsetTop = 0, scale = 1) {
  return page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) {
      if (values.height == null) delete visualViewport[key];
      else Object.defineProperty(visualViewport, key, {configurable: true, value});
    }
    visualViewport.dispatchEvent(new Event("resize"));
  }, {height, offsetTop, scale});
};
