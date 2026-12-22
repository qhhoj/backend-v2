import { checkDataRoots } from './data-roots';

describe('checkDataRoots', () => {
  const separate = {
    mediaRoot: '/srv/media',
    mediaUrl: '/media',
    problemDataRoot: '/srv/problem-data',
    pdfCacheRoot: '/srv/pdf-cache',
    contestDataRoot: '/srv/contest',
    userDataRoot: '/srv/users',
  };

  it('names each data root inside the served media root', () =>
    expect(
      checkDataRoots({
        ...separate,
        problemDataRoot: '/srv/media/problems',
        pdfCacheRoot: '/srv/media',
        contestDataRoot: '/srv/media/contest',
        userDataRoot: '/srv/media/users',
      }),
    ).toEqual([
      'PROBLEM_DATA_ROOT must not be inside MEDIA_ROOT',
      'PDF_CACHE_ROOT must not be inside MEDIA_ROOT',
      'CONTEST_DATA_ROOT must not be inside MEDIA_ROOT',
      'USER_DATA_ROOT must not be inside MEDIA_ROOT',
    ]));
  it('refuses nested contest and user data roots either way round', () => {
    const nested =
      'USER_DATA_ROOT and CONTEST_DATA_ROOT must be separate directories';
    expect(
      checkDataRoots({
        ...separate,
        contestDataRoot: '/srv/data',
        userDataRoot: '/srv/data/users',
      }),
    ).toEqual([nested]);
    expect(
      checkDataRoots({
        ...separate,
        contestDataRoot: '/srv/data/contest',
        userDataRoot: '/srv/data',
      }),
    ).toEqual([nested]);
  });
  it('accepts separate roots and unset ones', () => {
    expect(checkDataRoots(separate)).toEqual([]);
    expect(
      checkDataRoots({
        ...separate,
        contestDataRoot: null,
        userDataRoot: null,
      }),
    ).toEqual([]);
  });
});
