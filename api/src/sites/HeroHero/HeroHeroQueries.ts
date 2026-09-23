// Doslovná kopie GraphQL operace, kterou posílá herohero.co web klient.
// Vygenerováno z `herohero ojeb/new.js` - neupravovat ručně, jinak API vrátí
// PersistedQueryNotFound / validation error.

export const GetPostDetailPageQuery = `query GetPostDetailPageQuery($id: ID!) {
  post(id: $id) {
    __typename
    id
    publishedAt
    counts {
      comments
    }
    user {
      ...SubscribeModalCreator
      verified
      counts {
        supporters
      }
      image {
        url
      }
      tierMonthly {
        ...UserTier
      }
      tierYearly {
        ...UserTier
      }
      profileType
      subscribeRequestState
      subscription {
        status
      }
    }
    ... on CompleteContentPost {
      ...PostDetailCompleteContentPost
    }
    ... on PreviewContentPost {
      ...PostDetailPreviewContentPost
    }
    ... on LimitedContentPost {
      ...PostDetailLimitedContentPost
    }
  }
}

fragment SubscribeModalCreator on User {
  id
  name
  path
  subscribable
  hasBlockedMe
  paymentMethods
  bundleIds
  analytics {
    ...UserAnalytics
  }
  isFollowing
}

fragment UserAnalytics on UserAnalytics {
  facebookPixelId
  tiktokPixelId
  googleAdsConversionId
  googleAdsConversionId
  googleAdsConversionLabel
  ga4Stream
  leadHub
}

fragment UserTier on Tier {
  id
  currency
  priceCents
}

fragment PostDetailCompleteContentPost on CompleteContentPost {
  id
  publishedAt
  state
  text
  textHtml
  title
  pinnedAt
  isAgeRestricted
  isSponsored
  savedPostInfo {
    savedAt
  }
  poll {
    ...PostCompleteContentPoll
  }
  bolt {
    totalCount
    myCount
    uniqueCount
  }
  assets {
    __typename
    ... on PostDocumentAsset {
      __typename
      url
      thumbnailUrl
      thumbnail {
        url
        width
        height
      }
      name
    }
    ... on PostImageAsset {
      __typename
      url
      width
      height
      isInlined
    }
    ... on PostYoutubeAsset {
      __typename
      id
      thumbnailUrl
      thumbnail {
        url
        width
        height
      }
    }
    ... on PostGjirafaLivestreamAsset {
      __typename
      gjirafaId
      playbackUrl
      thumbnailUrl
      thumbnail {
        url
        width
        height
      }
    }
    ... on PostGjirafaAsset {
      __typename
      gjirafaId
      thumbnailUrl
      thumbnailBlurhash
      thumbnail {
        url
        width
        height
      }
      hasVideo
      isDuplicateAudio
      audioStaticUrl
      audioStreamUrl
      videoStreamUrl
      previewAnimatedUrl
      previewStripUrl
      previewStaticUrl
      duration
      width
      height
      keyId
      status
      timestamp
      isLivestreamRecording
    }
    ... on PostBunnyAsset {
      __typename
      url
    }
  }
}

fragment PostCompleteContentPoll on Poll {
  id
  deadline
  options {
    id
    title
    voteCount
    hasVotedFor
  }
}

fragment PostDetailPreviewContentPost on PreviewContentPost {
  id
  publishedAt
  bolt {
    totalCount
    myCount
    uniqueCount
  }
  savedPostInfo {
    savedAt
  }
  ...PreviewPostAssets
  title
  text
  textHtml
  isTextTruncated
  poll {
    options {
      voteCount
      title
    }
  }
}

fragment PreviewPostAssets on PreviewContentPost {
  assets {
    ...PostPreviewAssetFields
  }
}

fragment PostPreviewAssetFields on PostPreviewAsset {
  __typename
  ... on PostPreviewImageAsset {
    url
    width
    height
    isInlined
  }
  ... on PostPreviewGjirafaAsset {
    previewAnimatedUrl
    previewStaticUrl
    duration
    previewGjirafaAssetType: type
    width
    height
    thumbnailUrl
    thumbnailBlurhash
    isDuplicateAudio
    thumbnail {
      url
      width
      height
    }
  }
  ... on PostPreviewDocumentAsset {
    name
    previewDocumentType: type
    thumbnailUrl
    thumbnail {
      url
      width
      height
    }
  }
  ... on PostPreviewGjirafaLiveAsset {
    thumbnailUrl
    thumbnail {
      url
      width
      height
    }
  }
  ... on PostPreviewYoutubeAsset {
    thumbnailUrl
    thumbnail {
      url
      width
      height
    }
  }
}

fragment PostDetailLimitedContentPost on LimitedContentPost {
  id
  publishedAt
  bolt {
    totalCount
    myCount
    uniqueCount
  }
  savedPostInfo {
    savedAt
  }
}`;
